/*
Copyright 2026 Element Creations Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { useId, type FC } from "react";
import {
  SpotlightViewIcon,
  GridIcon,
  DragGridIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";
import classNames from "classnames";

import { type LayoutSwitchViewModel } from "../state/LayoutSwitchViewModel";
import { useBehavior } from "../useBehavior";
import { useTranslation } from "react-i18next";
import { IconButton, Switch, Tooltip } from "@vector-im/compound-web";

import styles from "./LayoutSwitch.module.css";

interface Props {
  vm: LayoutSwitchViewModel;
  className?: string;
}

export const LayoutSwitch: FC<Props> = ({ vm, className }) => {
  const { t } = useTranslation();
  const layout = useBehavior(vm.layout$);
  const name = useId();

  const freedom = layout === "freedom";

  return (
    <div className={classNames(className, styles.layoutSwitch)}>
      <Tooltip label={t("layout_freedom_label")}>
        <IconButton
          aria-pressed={freedom}
          className={classNames(styles.freedom, { [styles.active]: freedom })}
          onClick={() => vm.setLayout(freedom ? "grid" : "freedom")}
          data-testid="layout_freedom"
        >
          <DragGridIcon aria-hidden />
        </IconButton>
      </Tooltip>
      <Switch<"spotlight", "grid">
        name={name}
        aria-label={t("layout_switch_label")}
        leftLabel={t("layout_spotlight_label")}
        leftValue="spotlight"
        leftIcon={SpotlightViewIcon}
        rightLabel={t("layout_grid_label")}
        rightValue="grid"
        rightIcon={GridIcon}
        // Freedom is a kind of grid as far as this switch is concerned
        value={layout === "spotlight" ? "spotlight" : "grid"}
        onChange={vm.setLayout}
      />
    </div>
  );
};
