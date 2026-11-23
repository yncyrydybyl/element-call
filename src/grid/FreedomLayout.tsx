/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  type Observable,
  combineLatest,
  distinctUntilChanged,
  map,
  merge,
  of,
  skip,
  switchMap,
} from "rxjs";

import {
  type Drag,
  type FreedomLayout as FreedomLayoutModel,
} from "../state/layout-types.ts";
import {
  GridTileViewModel,
  type TileViewModel,
} from "../state/TileViewModel.ts";
import styles from "./FreedomLayout.module.css";
import { type CallLayout, arrangeTiles } from "./CallLayout";
import { offset, useUpdateLayout, useVisibleTiles } from "./Grid";
import { useBehavior } from "../useBehavior";
import { useMergedRefs } from "../useMergedRefs";

interface FreedomCSSProperties extends CSSProperties {
  "--gap": string;
  "--unit-width": string;
  "--unit-height": string;
  "--columns": number;
  "--normal-span": number;
  "--double-span": number;
  "--triple-span": number;
  "--full-width": string;
  "--full-height": string;
  "--icon-size": string;
}

/**
 * The sizes a tile cycles through when clicked, in order: a small icon, the
 * normal size, double and triple width and height, then filling the whole call
 * area. Clicking a full tile wraps back around to the icon.
 */
const tileSizes = ["icon", "normal", "double", "triple", "full"] as const;
type TileSize = (typeof tileSizes)[number];

export function nextTileSize(size: TileSize): TileSize {
  return tileSizes[(tileSizes.indexOf(size) + 1) % tileSizes.length];
}

/**
 * How many normal tiles' worth of grid space a tile of each size takes up,
 * used to size the grid. Icons sit in a strip of their own and full tiles fill
 * the view on their own, so neither counts.
 */
const tileWeights: Record<TileSize, number> = {
  icon: 0,
  normal: 1,
  double: 4,
  triple: 9,
  full: 0,
};

/**
 * The grid is laid out in units of half a normal tile's width and height.
 */
const unitSpans: Record<Exclude<TileSize, "icon" | "full">, number> = {
  normal: 2,
  double: 4,
  triple: 6,
};

/** The width and height of an icon tile, in pixels. */
const iconSize = 72;
/** The height of an area's caption, and of the hint in an empty area. */
const captionHeight = 28;
const hintHeight = 56;

/**
 * How long someone counts as active after they stop speaking, keeping them
 * among the active tiles of the auto area.
 */
export const activeWindowMs = 20_000;

/**
 * The slot ID of the tile showing screen shares. It sits in the grid among the
 * people, so it can be moved and resized like any other tile.
 */
const screenShareId = "spotlight";

type Area = "arranged" | "auto";

/**
 * Puts the tile IDs in the order the user arranged them, keeping that order
 * across people joining and leaving: leavers drop out, joiners go at the end.
 */
export function arrangeIds(
  order: readonly string[],
  ids: readonly string[],
): string[] {
  const present = new Set(ids);
  const kept = order.filter((id) => present.has(id));
  const known = new Set(kept);
  return [...kept, ...ids.filter((id) => !known.has(id))];
}

/**
 * Moves the tile `from` to where the tile `to` is.
 */
export function moveId(
  ids: readonly string[],
  from: string,
  to: string,
): string[] {
  const result = ids.filter((id) => id !== from);
  result.splice(ids.indexOf(to), 0, from);
  return result;
}

/**
 * Where a dragged tile lands: in the arranged area, before the given tile or
 * at the end, or back in the auto area.
 */
export type Drop =
  | { area: "arranged"; before?: string }
  | { area: "auto"; before?: undefined };

/**
 * The arranged tile IDs after dropping the tile `id`.
 */
export function dropId(
  arranged: readonly string[],
  id: string,
  drop: Drop,
): string[] {
  if (drop.area === "auto") return arranged.filter((a) => a !== id);
  if (drop.before !== undefined && arranged.includes(drop.before))
    return arranged.includes(id)
      ? moveId(arranged, id, drop.before)
      : [
          ...arranged.slice(0, arranged.indexOf(drop.before)),
          id,
          ...arranged.slice(arranged.indexOf(drop.before)),
        ];
  return [...arranged.filter((a) => a !== id), id];
}

/**
 * Sorts the tiles of the auto area: those active now or within
 * {@link activeWindowMs} first, then everyone else, each in order of arrival.
 */
export function sortAuto(
  ids: readonly string[],
  arrival: ReadonlyMap<string, number>,
  lastActive: ReadonlyMap<string, number>,
  now: number,
): string[] {
  const active = (id: string): boolean =>
    now - (lastActive.get(id) ?? -Infinity) < activeWindowMs;
  const arrived = (id: string): number => arrival.get(id) ?? Infinity;
  return [...ids].sort(
    (a, b) => Number(active(b)) - Number(active(a)) || arrived(a) - arrived(b),
  );
}

interface TileState {
  video: boolean;
  speaking: boolean;
}

function tileState(vm: TileViewModel): TileState {
  // Screen shares always have something to show
  if (!(vm instanceof GridTileViewModel))
    return { video: true, speaking: false };
  const media = vm.media$.value;
  return media.type === "user"
    ? { video: media.videoEnabled$.value, speaking: media.speaking$.value }
    : { video: false, speaking: false };
}

function tileState$(vm: TileViewModel): Observable<TileState> {
  if (!(vm instanceof GridTileViewModel)) return of(tileState(vm));
  return vm.media$.pipe(
    switchMap((media) =>
      media.type === "user"
        ? combineLatest([media.videoEnabled$, media.speaking$]).pipe(
            map(([video, speaking]) => ({ video, speaking })),
          )
        : of({ video: false, speaking: false }),
    ),
    distinctUntilChanged(
      (a, b) => a.video === b.video && a.speaking === b.speaking,
    ),
  );
}

/**
 * Reads whether each tile shows video and is speaking, re-rendering when that
 * changes.
 */
function useTileStates(
  tiles: ReadonlyMap<string, TileViewModel>,
): Map<string, TileState> {
  const [, update] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const subscription = merge(
      ...[...tiles.values()].map((vm) => tileState$(vm).pipe(skip(1))),
    ).subscribe(update);
    return (): void => subscription.unsubscribe();
  }, [tiles]);
  return new Map([...tiles].map(([id, vm]) => [id, tileState(vm)]));
}

/**
 * An implementation of the "freedom" layout. The stage is split in two: an
 * arranged area that the user fills by dragging tiles into it, keeping them in
 * the order they were dropped, and an auto area below it holding everyone
 * else, sorted by activity and arrival (see {@link sortAuto}). Clicking a tile
 * grows it to the next size (see {@link tileSizes}). People without video
 * start out as icons and screen shares as double size tiles.
 */
export const makeFreedomLayout: CallLayout<FreedomLayoutModel> = ({
  minBounds$,
}) => ({
  foreground: "fixed",

  // Nothing floats in this layout; every tile lives in the grid
  fixed: function FreedomLayoutFixed({ ref }): ReactNode {
    useUpdateLayout();
    return <div ref={ref} className={styles.fixed} />;
  },

  scrolling: function FreedomLayout({ ref, model, Slot }): ReactNode {
    useUpdateLayout();
    useVisibleTiles(model.setVisibleTiles);
    const { t } = useTranslation();
    const { width, height: minHeight } = useBehavior(minBounds$);

    const [arranged, setArranged] = useState<string[]>([]);
    // Sizes the user has picked by clicking tiles
    const [sizes, setSizes] = useState<ReadonlyMap<string, TileSize>>(
      new Map(),
    );
    const tiles = useMemo(() => {
      const result = new Map<string, TileViewModel>(
        model.grid.map((m) => [m.id, m]),
      );
      if (model.spotlight) result.set(screenShareId, model.spotlight.vm);
      return result;
    }, [model.grid, model.spotlight]);
    const states = useTileStates(tiles);

    // When each tile first appeared, and when each person was last active
    const history = useRef({
      arrivals: 0,
      arrival: new Map<string, number>(),
      speaking: new Set<string>(),
      lastActive: new Map<string, number>(),
    }).current;
    const now = Date.now();
    for (const [id, { speaking }] of states) {
      if (!history.arrival.has(id)) history.arrival.set(id, history.arrivals++);
      if (speaking) history.speaking.add(id);
      // Activity lasts until they stop speaking
      if (speaking || history.speaking.delete(id))
        history.lastActive.set(id, now);
    }

    // Re-sort once the next person's activity runs out
    const [, expire] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
      const ends = [...history.lastActive]
        .filter(([id]) => !history.speaking.has(id))
        .map(([, at]) => at + activeWindowMs - Date.now())
        .filter((ms) => ms > 0);
      if (ends.length === 0) return;
      const timeout = setTimeout(expire, Math.min(...ends) + 50);
      return (): void => clearTimeout(timeout);
      // Activity only changes on render, when `now` does
    }, [history, now]);

    const arrangedIds = arranged.filter((id) => tiles.has(id));
    const autoIds = sortAuto(
      [...tiles.keys()].filter((id) => !arrangedIds.includes(id)),
      history.arrival,
      history.lastActive,
      now,
    );
    // A screen share the user hasn't placed yet goes first
    if (autoIds.includes(screenShareId))
      autoIds.unshift(...autoIds.splice(autoIds.indexOf(screenShareId), 1));

    const sizeOf = (id: string): TileSize =>
      sizes.get(id) ??
      (id === screenShareId
        ? "double"
        : states.get(id)?.video
          ? "normal"
          : "icon");

    // Leave room for the captions, the hint and the icon strips
    const iconsPerRow = Math.max(1, Math.floor((width + 16) / (iconSize + 16)));
    const iconRows = [arrangedIds, autoIds].reduce(
      (rows, ids) =>
        rows +
        Math.ceil(
          ids.filter((id) => sizeOf(id) === "icon").length / iconsPerRow,
        ),
      0,
    );
    const reserved =
      2 * captionHeight +
      (arrangedIds.length === 0 ? hintHeight : 0) +
      iconRows * (iconSize + 16);
    const weight = [...tiles.keys()].reduce(
      (sum, id) => sum + tileWeights[sizeOf(id)],
      0,
    );
    const { gap, tileWidth, tileHeight, columns } = arrangeTiles(
      width,
      Math.max(minHeight / 3, minHeight - reserved),
      Math.max(1, Math.ceil(weight)),
    );
    const unitColumns = 2 * Math.max(1, Math.floor(columns));
    const span = (size: keyof typeof unitSpans): number =>
      Math.min(unitSpans[size], unitColumns);

    const root = useRef<HTMLDivElement | null>(null);
    const mergedRef = useMergedRefs(root, ref);
    const arrangedRef = useRef(arrangedIds);
    arrangedRef.current = arrangedIds;

    // Where the dragged tile will land, highlighted while dragging. Tiles are
    // only moved on drop: moving them mid-drag would move the dragged tile's
    // element in the DOM, which cancels the drag gesture.
    const [dropTarget, setDropTarget] = useState<{
      slot?: string;
      area?: Area;
    } | null>(null);

    const onDrag = useCallback(
      (tileId: string, { x, y, endOfGesture }: Drag) => {
        const grid = root.current?.parentElement;
        if (!root.current || !grid) return;
        const slots = [
          ...root.current.querySelectorAll<HTMLElement>("[data-id]"),
        ];
        const dragged = slots.find((s) => s.dataset.id === tileId);
        if (!dragged) return;

        // The tile lands wherever its centre is
        const cx = x + dragged.offsetWidth / 2;
        const cy = y + dragged.offsetHeight / 2;
        const under = (e: HTMLElement): boolean => {
          const o = offset(e, grid);
          return (
            cx >= o.x &&
            cx <= o.x + e.offsetWidth &&
            cy >= o.y &&
            cy <= o.y + e.offsetHeight
          );
        };
        const slot = slots.find((s) => s !== dragged && under(s));
        const area = [
          ...root.current.querySelectorAll<HTMLElement>("[data-area]"),
        ].find(under)?.dataset.area as Area | undefined;
        const from: Area = arrangedRef.current.includes(tileId)
          ? "arranged"
          : "auto";

        let drop: Drop | null = null;
        if (area === "arranged")
          drop = {
            area,
            before: slot?.closest("[data-area='arranged']")
              ? slot.dataset.id
              : undefined,
          };
        else if (area === "auto" && from === "arranged") drop = { area };

        if (endOfGesture) {
          setDropTarget(null);
          if (drop) setArranged(dropId(arrangedRef.current, tileId, drop));
        } else if (drop?.before !== undefined) {
          setDropTarget({ slot: drop.before });
        } else if (drop) {
          setDropTarget({ area: drop.area });
        } else {
          // Back where it came from
          setDropTarget({ slot: tileId });
        }
      },
      [],
    );

    const dragHandlers = useMemo(
      () =>
        new Map(
          [...tiles.keys()].map((id) => [id, (d: Drag): void => onDrag(id, d)]),
        ),
      [tiles, onDrag],
    );
    const sizeOfRef = useRef(sizeOf);
    sizeOfRef.current = sizeOf;
    const tapHandlers = useMemo(
      () =>
        new Map(
          [...tiles.keys()].map((id) => [
            id,
            (): void => {
              const current = sizeOfRef.current(id);
              setSizes((prev) => {
                const size = nextTileSize(prev.get(id) ?? current);
                const next = new Map(prev);
                // Only one tile can fill the view; any other drops back
                if (size === "full")
                  for (const [other, s] of next)
                    if (s === "full") next.set(other, "normal");
                next.set(id, size);
                return next;
              });
            },
          ]),
        ),
      [tiles],
    );

    const renderSlot = (id: string): ReactNode => (
      <Slot
        key={id}
        className={styles.slot}
        id={id}
        model={tiles.get(id)!}
        onDrag={dragHandlers.get(id)}
        onTap={tapHandlers.get(id)}
        data-size={sizeOf(id)}
        data-drop-target={id === dropTarget?.slot || undefined}
      />
    );
    const renderArea = (
      area: Area,
      ids: string[],
      caption: string,
      hint?: string,
    ): ReactNode => (
      <section
        className={styles.area}
        data-area={area}
        data-drop-target={dropTarget?.area === area || undefined}
      >
        <h2 className={styles.caption}>{caption}</h2>
        {hint && <p className={styles.hint}>{hint}</p>}
        <div className={styles.grid}>
          {ids.filter((id) => sizeOf(id) !== "icon").map(renderSlot)}
        </div>
        <div className={styles.icons}>
          {ids.filter((id) => sizeOf(id) === "icon").map(renderSlot)}
        </div>
      </section>
    );

    return (
      <div
        ref={mergedRef}
        className={styles.scrolling}
        style={
          {
            width,
            "--gap": `${gap}px`,
            "--unit-width": `${Math.floor((tileWidth - gap) / 2)}px`,
            "--unit-height": `${Math.floor((tileHeight - gap) / 2)}px`,
            "--columns": unitColumns,
            "--normal-span": span("normal"),
            "--double-span": span("double"),
            "--triple-span": span("triple"),
            "--full-width": `${Math.max(0, width - 2 * gap)}px`,
            "--full-height": `${Math.max(0, minHeight - 2 * gap - reserved)}px`,
            "--icon-size": `${iconSize}px`,
          } as FreedomCSSProperties
        }
      >
        {renderArea(
          "arranged",
          arrangedIds,
          t("layout_freedom_arranged"),
          arrangedIds.length === 0
            ? t("layout_freedom_arranged_hint")
            : undefined,
        )}
        {renderArea("auto", autoIds, t("layout_freedom_auto"))}
      </div>
    );
  },
});
