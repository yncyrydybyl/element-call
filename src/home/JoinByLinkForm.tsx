/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE in the repository root for full details.
*/

import { type FC, type FormEventHandler, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Heading, Text } from "@vector-im/compound-web";

import { FieldRow, InputField, ErrorMessage } from "../input/Input";
import { Form } from "../form/Form";
import { localUrlForCallLink } from "../utils/callLink";
import styles from "./JoinByLinkForm.module.css";

/**
 * Joins a call by its link, including calls hosted on another Element Call
 * deployment and homeserver (e.g. call.element.io).
 */
export const JoinByLinkForm: FC = () => {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error>();

  const onSubmit: FormEventHandler<HTMLFormElement> = useCallback(
    (e) => {
      e.preventDefault();
      const link = new FormData(e.target as HTMLFormElement).get("callLink");
      setError(undefined);
      setLoading(true);
      localUrlForCallLink(
        typeof link === "string" ? link : "",
        window.location.origin,
      )
        .then((url) => {
          if (!url) throw new Error(t("call_link_invalid"));
          // A full page load, since the homeserver is chosen at startup
          window.location.assign(url);
        })
        .catch((error) => {
          setLoading(false);
          setError(error);
        });
    },
    [t],
  );

  return (
    <section className={styles.section}>
      <Heading as="h2" size="sm" weight="semibold">
        {t("join_by_link_heading")}
      </Heading>
      <Text size="sm" className={styles.description}>
        {t("join_by_link_description")}
      </Text>
      <Form className={styles.form} onSubmit={onSubmit}>
        <FieldRow>
          <InputField
            id="callLink"
            name="callLink"
            label={t("join_by_link_label")}
            placeholder="https://call.element.io/room/#/…"
            type="url"
            required
            autoComplete="off"
            data-testid="home_callLink"
          />
        </FieldRow>
        {error && (
          <FieldRow>
            <ErrorMessage error={error} />
          </FieldRow>
        )}
        <Button
          type="submit"
          size="lg"
          kind="secondary"
          disabled={loading}
          data-testid="home_joinByLink"
        >
          {loading ? t("common.loading") : t("join_by_link_button")}
        </Button>
      </Form>
    </section>
  );
};
