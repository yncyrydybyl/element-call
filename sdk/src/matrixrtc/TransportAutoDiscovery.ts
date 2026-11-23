/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/
import { type Transport } from "matrix-js-sdk/lib/matrixrtc";
import { type IClientWellKnown, type MatrixClient } from "matrix-js-sdk";
import { AutoDiscovery } from "matrix-js-sdk/lib/autodiscovery";
import { type Logger } from "matrix-js-sdk/lib/logger";

import { doNetworkOperationWithRetry } from "../utils/network";

type TransportDiscoveryClient = Pick<
  MatrixClient,
  "getDomain" | "getRTCTransports"
>;

/** The legacy MSC4143 key homeservers without the transports endpoint advertise in `.well-known/matrix/client`. */
export const WELL_KNOWN_RTC_FOCI_KEY = "org.matrix.msc4143.rtc_foci";

export type WellKnownFetcher = (domain: string) => Promise<IClientWellKnown>;

export interface TransportAutoDiscoveryProps {
  client: TransportDiscoveryClient;
  /** The transport types we want to discover. Those are the ones, the local media backend supports. most preferred first. */
  transportTypes: readonly string[];
  /** A transport to use when the homeserver advertises none of the types. */
  fallbackTransport?: Transport;
  /** Fetches the homeserver's client `.well-known`. Defaults to {@link AutoDiscovery.getRawClientConfig}. */
  wellKnownFetcher?: WellKnownFetcher;
  logger: Logger;
}

export class TransportAutoDiscovery {
  private readonly client: TransportDiscoveryClient;
  private readonly transportTypes: readonly string[];
  private readonly fallbackTransport: Transport | undefined;
  private readonly wellKnownFetcher: WellKnownFetcher;
  private readonly logger: Logger;

  public constructor({
    client,
    transportTypes,
    fallbackTransport,
    wellKnownFetcher = async (domain): Promise<IClientWellKnown> =>
      AutoDiscovery.getRawClientConfig(domain),
    logger,
  }: TransportAutoDiscoveryProps) {
    this.client = client;
    this.transportTypes = transportTypes;
    this.fallbackTransport = fallbackTransport;
    this.wellKnownFetcher = wellKnownFetcher;
    this.logger = logger.getChild("[TransportAutoDiscovery]");
  }

  public async discoverPreferredTransport(): Promise<Transport | null> {
    // 1) backend transports
    const backendTransport = await this.tryBackendTransports();
    if (backendTransport) {
      this.logger.info(
        `Found backend transport: ${JSON.stringify(backendTransport)}`,
      );
      return backendTransport;
    }

    // 2) legacy .well-known rtc_foci, for homeservers without the transports endpoint
    const wellKnownTransport = await this.tryWellKnownTransports();
    if (wellKnownTransport) {
      this.logger.info(
        `Found .well-known transport: ${JSON.stringify(wellKnownTransport)}`,
      );
      return wellKnownTransport;
    }

    // 3) the host's fallback
    if (this.fallbackTransport) {
      this.logger.info(
        `Found fallback transport: ${JSON.stringify(this.fallbackTransport)}`,
      );
      return this.fallbackTransport;
    }

    return null;
  }

  /**
   * Fetches the first transport of the backend's most preferred type from the homeserver.
   * This will not throw errors, but instead just log them and return null if the expected config is not found or malformed.
   * @private
   */
  private async tryBackendTransports(): Promise<Transport | null> {
    const client = this.client;
    // MSC4143: Attempt to fetch transports from backend.
    this.logger.info("First try to use getRTCTransports end point ...");
    try {
      const transportList = await doNetworkOperationWithRetry(async () =>
        client.getRTCTransports(),
      );
      const first = this.pickPreferred(transportList);
      if (first) return first;
      this.logger.info(
        `No ${this.transportTypes.join(" or ")} transport found in getRTCTransports end point`,
        transportList,
      );
    } catch (ex) {
      this.logger.info(`Failed to use getRTCTransports end point: ${ex}`);
    }
    return null;
  }

  /**
   * Reads the first transport of the backend's most preferred type from the
   * homeserver's `.well-known/matrix/client` under {@link WELL_KNOWN_RTC_FOCI_KEY}.
   * Like {@link tryBackendTransports} this never throws.
   */
  private async tryWellKnownTransports(): Promise<Transport | null> {
    const domain = this.client.getDomain();
    if (!domain) {
      this.logger.info("No domain known for the client, skipping .well-known");
      return null;
    }
    try {
      const wellKnown = await this.wellKnownFetcher(domain);
      const foci: unknown = wellKnown[WELL_KNOWN_RTC_FOCI_KEY];
      if (foci === undefined) {
        this.logger.info(
          `No ${WELL_KNOWN_RTC_FOCI_KEY} in .well-known for ${domain}`,
        );
        return null;
      }
      if (!Array.isArray(foci)) {
        this.logger.warn(
          `${WELL_KNOWN_RTC_FOCI_KEY} in .well-known for ${domain} is not an array`,
        );
        return null;
      }
      const first = this.pickPreferred(
        foci.filter(
          (f: unknown): f is Transport =>
            typeof f === "object" &&
            f !== null &&
            typeof (f as { type?: unknown }).type === "string",
        ),
      );
      if (first) return first;
      this.logger.info(
        `No ${this.transportTypes.join(" or ")} transport found in .well-known for ${domain}`,
        foci,
      );
    } catch (ex) {
      this.logger.info(`Failed to read .well-known for ${domain}: ${ex}`);
    }
    return null;
  }

  /** The first transport of the most preferred type, or null. */
  private pickPreferred(transports: readonly Transport[]): Transport | null {
    for (const type of this.transportTypes) {
      const first = transports.find((transport) => transport.type === type);
      if (first) return first;
    }
    return null;
  }
}
