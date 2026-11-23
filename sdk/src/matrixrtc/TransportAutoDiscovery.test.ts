/*
Copyright 2025 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  beforeEach,
  describe,
  expect,
  it,
  type MockedObject,
  vi,
} from "vitest";
import { type IClientWellKnown, MatrixError } from "matrix-js-sdk";
import { AutoDiscovery } from "matrix-js-sdk/lib/autodiscovery";
import { logger as rootLogger } from "matrix-js-sdk/lib/logger";
import { type Transport } from "matrix-js-sdk/lib/matrixrtc";

import {
  TransportAutoDiscovery,
  type TransportAutoDiscoveryProps,
  WELL_KNOWN_RTC_FOCI_KEY,
  type WellKnownFetcher,
} from "./TransportAutoDiscovery.ts";

type DiscoveryClient = TransportAutoDiscoveryProps["client"];

const backendTransport: Transport = {
  type: "livekit",
  livekit_service_url: "https://backend.example.org",
};

const configTransport: Transport = {
  type: "livekit",
  livekit_service_url: "https://config.example.org",
};

const wellKnownTransport: Transport = {
  type: "livekit",
  livekit_service_url: "https://well-known.example.org",
};

function makeClient(): MockedObject<DiscoveryClient> {
  return {
    getRTCTransports: vi.fn().mockResolvedValue([]),
    getDomain: vi.fn().mockReturnValue("example.org"),
  } as unknown as MockedObject<DiscoveryClient>;
}

function wellKnownWith(
  foci: unknown,
): ReturnType<typeof vi.fn<(domain: string) => Promise<IClientWellKnown>>> {
  return vi.fn(async () =>
    Promise.resolve({ [WELL_KNOWN_RTC_FOCI_KEY]: foci } as IClientWellKnown),
  );
}

const transportsEndpointMissing = new MatrixError(
  { errcode: "M_UNRECOGNIZED", error: "Unrecognized request" },
  404,
);

describe("TransportAutoDiscovery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    // Never reach the network for a homeserver's .well-known in tests
    vi.spyOn(AutoDiscovery, "getRawClientConfig").mockResolvedValue({});
  });
  const VALID_TEST_CASES: Array<{ transports: Transport[] }> = [
    { transports: [backendTransport] },
    // will pick the first livekit transport in the list, even if there are other non-livekit transports
    { transports: [{ type: "not_livekit" }, backendTransport] },
  ];
  it.each(VALID_TEST_CASES)(
    "prefers backend transport other app config $transports",
    async ({ transports }) => {
      const client = makeClient();
      client.getRTCTransports.mockResolvedValue(transports);

      const discovery = new TransportAutoDiscovery({
        client,
        transportTypes: ["m.livekit", "livekit"],
        fallbackTransport: configTransport,
        logger: rootLogger,
      });

      const discoveredTransport = await discovery.discoverPreferredTransport();

      expect(discoveredTransport).toStrictEqual(backendTransport);
      expect(discoveredTransport).not.toStrictEqual(configTransport);

      expect(client.getRTCTransports).toHaveBeenCalledTimes(1);
    },
  );

  it("prefers a transport of an earlier type over one listed before it", async () => {
    const mLivekit: Transport = {
      type: "m.livekit",
      url: "wss://sfu.example.org",
    };
    const client = makeClient();
    client.getRTCTransports.mockResolvedValue([backendTransport, mLivekit]);

    const discovery = new TransportAutoDiscovery({
      client,
      transportTypes: ["m.livekit", "livekit"],
      fallbackTransport: configTransport,
      logger: rootLogger,
    });

    await expect(discovery.discoverPreferredTransport()).resolves.toStrictEqual(
      mLivekit,
    );
  });

  it("Retries limit_exceeded backend transport", async () => {
    const client = makeClient();
    client.getRTCTransports
      .mockRejectedValueOnce(
        new MatrixError(
          {
            errcode: "M_LIMIT_EXCEEDED",
            error: "Too many requests",
            retry_after_ms: 100,
          },
          429,
        ),
      )
      .mockResolvedValue([backendTransport]);

    const discovery = new TransportAutoDiscovery({
      client,
      transportTypes: ["m.livekit", "livekit"],
      fallbackTransport: configTransport,
      logger: rootLogger,
    });

    await expect(discovery.discoverPreferredTransport()).resolves.toStrictEqual(
      backendTransport,
    );

    expect(client.getRTCTransports).toHaveBeenCalledTimes(2);
  });

  const INVALID_TEST_CASES: Array<{ transports: Transport[] }> = [
    { transports: [] },
    { transports: [{ type: "not_livekit" }] },
  ];
  it.each(INVALID_TEST_CASES)(
    "falls back to config when backend has no (valid) livekit transports $transports",
    async ({ transports }) => {
      const client = makeClient();
      client.getRTCTransports.mockResolvedValue(transports);

      const discovery = new TransportAutoDiscovery({
        client,
        transportTypes: ["m.livekit", "livekit"],
        fallbackTransport: configTransport,
        logger: rootLogger,
      });

      const discoveredTransport = await discovery.discoverPreferredTransport();
      expect(discoveredTransport).not.toStrictEqual(backendTransport);
      expect(discoveredTransport).toStrictEqual(configTransport);
    },
  );

  it("returns null when backend and config are all unavailable", async () => {
    const client = makeClient();
    client.getRTCTransports.mockResolvedValue([]);

    const discovery = new TransportAutoDiscovery({
      client,
      transportTypes: ["m.livekit", "livekit"],
      fallbackTransport: undefined,
      logger: rootLogger,
    });

    await expect(discovery.discoverPreferredTransport()).resolves.toBeNull();
  });

  describe(".well-known fallback", () => {
    it("is not consulted when the transports endpoint has a transport", async () => {
      const client = makeClient();
      client.getRTCTransports.mockResolvedValue([backendTransport]);
      const wellKnownFetcher = wellKnownWith([wellKnownTransport]);

      const discovery = new TransportAutoDiscovery({
        client,
        transportTypes: ["m.livekit", "livekit"],
        wellKnownFetcher,
        logger: rootLogger,
      });

      await expect(
        discovery.discoverPreferredTransport(),
      ).resolves.toStrictEqual(backendTransport);
      expect(wellKnownFetcher).not.toHaveBeenCalled();
    });

    const NO_BACKEND_CASES: Array<{
      name: string;
      setup: (client: MockedObject<DiscoveryClient>) => void;
    }> = [
      {
        name: "the transports endpoint is missing",
        setup: (client) =>
          client.getRTCTransports.mockRejectedValue(transportsEndpointMissing),
      },
      {
        name: "the transports endpoint is empty",
        setup: (client) => client.getRTCTransports.mockResolvedValue([]),
      },
      {
        name: "the transports endpoint has none of the types",
        setup: (client) =>
          client.getRTCTransports.mockResolvedValue([{ type: "not_livekit" }]),
      },
    ];
    it.each(NO_BACKEND_CASES)(
      "is used over the host's fallback when $name",
      async ({ setup }) => {
        const client = makeClient();
        setup(client);
        const wellKnownFetcher = wellKnownWith([wellKnownTransport]);

        const discovery = new TransportAutoDiscovery({
          client,
          transportTypes: ["m.livekit", "livekit"],
          fallbackTransport: configTransport,
          wellKnownFetcher,
          logger: rootLogger,
        });

        await expect(
          discovery.discoverPreferredTransport(),
        ).resolves.toStrictEqual(wellKnownTransport);
        expect(wellKnownFetcher).toHaveBeenCalledExactlyOnceWith("example.org");
      },
    );

    it("picks the most preferred type from rtc_foci", async () => {
      const mLivekit: Transport = {
        type: "m.livekit",
        url: "wss://sfu.example.org",
      };
      const client = makeClient();

      const discovery = new TransportAutoDiscovery({
        client,
        transportTypes: ["m.livekit", "livekit"],
        wellKnownFetcher: wellKnownWith([
          { type: "not_livekit" },
          wellKnownTransport,
          mLivekit,
        ]),
        logger: rootLogger,
      });

      await expect(
        discovery.discoverPreferredTransport(),
      ).resolves.toStrictEqual(mLivekit);
    });

    it("skips malformed rtc_foci entries", async () => {
      const client = makeClient();

      const discovery = new TransportAutoDiscovery({
        client,
        transportTypes: ["m.livekit", "livekit"],
        wellKnownFetcher: wellKnownWith([
          null,
          "livekit",
          { type: 42 },
          wellKnownTransport,
        ]),
        logger: rootLogger,
      });

      await expect(
        discovery.discoverPreferredTransport(),
      ).resolves.toStrictEqual(wellKnownTransport);
    });

    const UNUSABLE_WELL_KNOWN_CASES: Array<{
      name: string;
      wellKnownFetcher: WellKnownFetcher;
    }> = [
      {
        name: "has no rtc_foci",
        wellKnownFetcher: async () => Promise.resolve({}),
      },
      {
        name: "has a non-array rtc_foci",
        wellKnownFetcher: wellKnownWith(wellKnownTransport),
      },
      { name: "has an empty rtc_foci", wellKnownFetcher: wellKnownWith([]) },
      {
        name: "has none of the types",
        wellKnownFetcher: wellKnownWith([{ type: "not_livekit" }]),
      },
      {
        name: "cannot be fetched",
        wellKnownFetcher: async () => Promise.reject(new Error("network down")),
      },
    ];
    it.each(UNUSABLE_WELL_KNOWN_CASES)(
      "falls through to the host's fallback when .well-known $name",
      async ({ wellKnownFetcher }) => {
        const client = makeClient();

        const discovery = new TransportAutoDiscovery({
          client,
          transportTypes: ["m.livekit", "livekit"],
          fallbackTransport: configTransport,
          wellKnownFetcher,
          logger: rootLogger,
        });

        await expect(
          discovery.discoverPreferredTransport(),
        ).resolves.toStrictEqual(configTransport);
      },
    );

    it("skips .well-known when the client has no domain", async () => {
      const client = makeClient();
      client.getDomain.mockReturnValue(null);
      const wellKnownFetcher = wellKnownWith([wellKnownTransport]);

      const discovery = new TransportAutoDiscovery({
        client,
        transportTypes: ["m.livekit", "livekit"],
        wellKnownFetcher,
        logger: rootLogger,
      });

      await expect(discovery.discoverPreferredTransport()).resolves.toBeNull();
      expect(wellKnownFetcher).not.toHaveBeenCalled();
    });

    it("reads the homeserver's .well-known through AutoDiscovery by default", async () => {
      const getRawClientConfig = vi
        .spyOn(AutoDiscovery, "getRawClientConfig")
        .mockResolvedValue({
          [WELL_KNOWN_RTC_FOCI_KEY]: [wellKnownTransport],
        } as IClientWellKnown);
      const client = makeClient();

      const discovery = new TransportAutoDiscovery({
        client,
        transportTypes: ["m.livekit", "livekit"],
        logger: rootLogger,
      });

      await expect(
        discovery.discoverPreferredTransport(),
      ).resolves.toStrictEqual(wellKnownTransport);
      expect(getRawClientConfig).toHaveBeenCalledExactlyOnceWith("example.org");
    });
  });
});
