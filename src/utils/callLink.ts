/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { logger } from "matrix-js-sdk/lib/logger";

import { isFailure } from "./fetch";

/**
 * Turns a link to a call on another Element Call deployment (e.g.
 * `https://call.element.io/room/#/name?roomId=!id:call.ems.host&password=…`)
 * into the same call on this deployment, or returns undefined if the input is
 * not such a link.
 *
 * The homeserver is normally resolved from the room ID's server part when the
 * page loads. Room IDs without one say nothing about where they live, so for
 * those the other deployment's config.json is asked for its homeserver.
 */
export async function localUrlForCallLink(
  input: string,
  origin: string,
): Promise<string | undefined> {
  let link: URL;
  try {
    link = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (link.protocol !== "https:" && link.protocol !== "http:") return undefined;

  // Call parameters may sit in the query or after the hash, as in /room/#/name?…
  const hashQuery = link.hash.includes("?")
    ? link.hash.slice(link.hash.indexOf("?"))
    : "";
  const params = new URLSearchParams(hashQuery || link.search);
  const roomId = params.get("roomId");
  if (!roomId?.startsWith("!")) return undefined;

  if (!roomId.includes(":") && !params.has("homeserver")) {
    const homeserver = await fetchHomeserver(link.origin);
    if (homeserver) params.set("homeserver", homeserver);
  }

  const hashPath = link.hash.includes("?")
    ? link.hash.slice(0, link.hash.indexOf("?"))
    : link.hash;
  const local = new URL("/room/", origin);
  local.hash = `${hashPath.replace(/^#/, "") || "/"}?${params.toString()}`;
  return local.href;
}

async function fetchHomeserver(origin: string): Promise<string | undefined> {
  try {
    const response = await fetch(new URL("/config.json", origin));
    if (isFailure(response)) return undefined;
    const baseUrl = (await response.json())?.default_server_config?.[
      "m.homeserver"
    ]?.base_url;
    return typeof baseUrl === "string" ? baseUrl : undefined;
  } catch (e) {
    logger.warn(`Could not read config.json of ${origin}`, e);
    return undefined;
  }
}
