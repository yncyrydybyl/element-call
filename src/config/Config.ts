/*
Copyright 2021-2024 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { merge } from "lodash-es";
import { logger } from "matrix-js-sdk/lib/logger";

import { getUrlParams } from "../UrlParams";
import {
  DEFAULT_CONFIG,
  type ConfigOptions,
  type ResolvedConfigOptions,
} from "./ConfigOptions";
import { isFailure } from "../utils/fetch";
import { MatrixRTCMode } from "./ConfigOptions";

const VALID_MATRIX_RTC_MODES: ReadonlySet<string> = new Set(
  Object.values(MatrixRTCMode),
);

export class Config {
  private static internalInstance: Config | undefined;

  public static get(): ResolvedConfigOptions {
    if (!this.internalInstance?.config)
      throw new Error("Config instance read before config got initialized");
    return this.internalInstance.config;
  }

  /**
   * Initializes the config by fetching `config.json`, locating it relative to
   * the current page.
   *
   * Does nothing if the config has already been initialized, including by
   * {@link Config.initWith}, so that the regular startup path can run unchanged
   * when a component host has already supplied the config.
   */
  public static async init(): Promise<void> {
    if (!Config.internalInstance?.initPromise) {
      const internalInstance = new Config();
      Config.internalInstance = internalInstance;

      let fetchTarget: string;

      if (
        window.location.pathname.endsWith("/room/") ||
        window.location.pathname.endsWith("/room")
      ) {
        // it looks like we are running in standalone mode so use the config at the root
        fetchTarget = new URL("/config.json", window.location.href).href;
      } else {
        // otherwise we are probably running as a widget so use the config in the same directory
        fetchTarget = "config.json";
      }

      Config.internalInstance.initPromise = downloadConfig(fetchTarget)
        .then((config) => {
          internalInstance.config = resolveConfig(config);
        })
        .then(async () => {
          const remote = remoteServerName(internalInstance.config!);
          if (remote) {
            const { baseUrl } = await fetchWellKnown(remote);
            internalInstance.remoteHomeserver = {
              baseUrl: baseUrl ?? `https://${remote}`,
              serverName: remote,
            };
          }
        });
    }
    return Config.internalInstance.initPromise;
  }

  /**
   * Initializes the config from an object supplied by the application hosting
   * the component, instead of fetching `config.json`.
   *
   * {@link Config.init} derives the location of `config.json` from
   * `window.location`, which only makes sense while Element Call owns the page.
   * As a component, the host owns the configuration and passes it in here.
   *
   * The config goes through the same validation and defaulting as a fetched
   * one, so that a supplied config behaves identically to a fetched one.
   *
   * Replaces any config initialized earlier.
   */
  public static initWith(config: ConfigOptions): void {
    const internalInstance = new Config();
    internalInstance.config = resolveConfig(config);
    // Mark initialization as already done, so that a later init() resolves
    // immediately rather than fetching config.json over the top of this.
    internalInstance.initPromise = Promise.resolve();
    Config.internalInstance = internalInstance;
  }

  /**
   * This is a alternative initializer that does not load anything
   * from a hosted config file but instead just initializes the config using the
   * default config.
   *
   * It is supposed to only be used in tests. (It is executed in `vite.setup.js`)
   */
  public static initDefault(): void {
    Config.initWith({});
  }

  // Convenience accessors
  public static defaultHomeserverUrl(): string | undefined {
    return (
      getUrlParams().homeserver ??
      Config.internalInstance?.remoteHomeserver?.baseUrl ??
      Config.get().default_server_config?.["m.homeserver"].base_url
    );
  }

  public static defaultServerName(): string | undefined {
    const homeserver = getUrlParams().homeserver;
    if (homeserver) {
      const url = new URL(homeserver);
      return url.hostname;
    }
    return (
      Config.internalInstance?.remoteHomeserver?.serverName ??
      Config.get().default_server_config?.["m.homeserver"].server_name
    );
  }

  /**
   * Whether this page is joining a call hosted on a homeserver other than the
   * configured one, so that its guest session must be kept apart.
   */
  public static isRemoteHomeserver(): boolean {
    return (
      Config.defaultServerName() !==
      Config.get().default_server_config?.["m.homeserver"].server_name
    );
  }

  public config?: ResolvedConfigOptions;
  private remoteHomeserver?: { baseUrl: string; serverName: string };
  private initPromise?: Promise<void>;
}

/**
 * Applies validation and the built-in defaults to a config, however it was
 * obtained. Deep-merges onto a fresh object so that the result never shares
 * nested state with {@link DEFAULT_CONFIG}.
 */
function resolveConfig(config: ConfigOptions): ResolvedConfigOptions {
  return merge({}, DEFAULT_CONFIG, validateConfig(config));
}

export function validateConfig(config: ConfigOptions): ConfigOptions {
  const mode = config.matrix_rtc_mode;
  if (mode !== undefined && !VALID_MATRIX_RTC_MODES.has(mode)) {
    logger.warn(
      `Ignoring invalid matrix_rtc_mode in config.json: ${String(mode)}`,
    );
    delete config.matrix_rtc_mode;
  }
  return config;
}

/**
 * A link copied from another Element Call deployment (e.g. call.element.io)
 * carries a room ID on that deployment's homeserver. Rather than requiring a
 * `homeserver` URL param, the guest registers on the server in the room ID's
 * server part, so that it can join the room.
 */
function remoteServerName(config: ResolvedConfigOptions): string | undefined {
  const params = getUrlParams();
  if (params.isWidget || params.homeserver) return undefined;
  const serverName = params.roomId?.split(":").slice(1).join(":");
  return serverName &&
    serverName !== config.default_server_config?.["m.homeserver"].server_name
    ? serverName
    : undefined;
}

interface WellKnown {
  baseUrl?: string;
}

async function fetchWellKnown(serverName: string): Promise<WellKnown> {
  try {
    const response = await fetch(
      `https://${serverName}/.well-known/matrix/client`,
    );
    if (isFailure(response)) return {};
    const wellKnown = await response.json();
    const baseUrl = wellKnown?.["m.homeserver"]?.base_url;
    return {
      baseUrl:
        typeof baseUrl === "string" ? baseUrl.replace(/\/+$/, "") : undefined,
    };
  } catch (e) {
    logger.warn(`Homeserver discovery for ${serverName} failed`, e);
    return {};
  }
}

async function downloadConfig(fetchTarget: string): Promise<ConfigOptions> {
  let response: Response;
  try {
    response = await fetch(fetchTarget);
  } catch (e) {
    // The embedded package ships no config.json, and some webviews (Element X
    // iOS) reject the fetch of a missing local file rather than answering 404.
    logger.info(`No config at ${fetchTarget}, using defaults`, e);
    // resolveConfig merges in the defaults.
    return {};
  }

  if (isFailure(response)) {
    // resolveConfig merges in the defaults.
    return {};
  }

  try {
    return await response.json();
  } catch (e) {
    logger.warn(`Config at ${fetchTarget} is not JSON, using defaults`, e);
    return {};
  }
}
