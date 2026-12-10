"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useCivics } from "@/components/civics/CivicsContext";
import type { LocalizedText } from "@/lib/graphql/region";

/**
 * What the region calls its government, in the reader's language (#1557):
 * its legislature's chambers and their members, and its county boards and
 * theirs, from its config. Where it names none, generic words ("member of
 * the state's lower house", "board member") rather than another state's.
 *
 * Each name is as a sentence uses it after "Each" or "your": "state
 * Assembly member", "supervisor".
 */

export type ChamberType = "STATE_ASSEMBLY_DISTRICT" | "STATE_SENATE_DISTRICT";

export interface GovernmentWords {
  /** The chamber, e.g. "Assembly". */
  chamber(type: ChamberType): string;
  /** One of its members, e.g. "state Assembly member". */
  member(type: ChamberType): string;
  /** The county board, e.g. "Board of Supervisors". */
  boardName: string;
  /** One of its members, e.g. "supervisor". */
  boardMember: string;
  /** The chambers the region names, lower first; empty where it names none. */
  namedChambers: string[];
}

/** The words in a language, or the English where it gives none. */
export function inLanguage(text: LocalizedText, language: string): string {
  const code = language.slice(0, 2).toLowerCase();
  const translated = (text as unknown as Record<string, string | null>)[code];
  return translated || text.en;
}

export function useGovernmentNames(): GovernmentWords {
  const { government } = useCivics();
  const { t, i18n } = useTranslation("common");
  const language = i18n.language ?? "en";
  return useMemo(() => {
    const declared = (type: ChamberType) =>
      government?.chambers.find((c) => c.districtType === type);
    const board = government?.countyBoard ?? null;
    return {
      chamber: (type) => {
        const named = declared(type)?.chamber;
        return named
          ? inLanguage(named, language)
          : t(`government.chamber.${type}`);
      },
      member: (type) => {
        const named = declared(type)?.member;
        return named
          ? inLanguage(named, language)
          : t(`government.member.${type}`);
      },
      boardName: board
        ? inLanguage(board.name, language)
        : t("government.boardName"),
      boardMember: board
        ? inLanguage(board.member, language)
        : t("government.boardMember"),
      namedChambers: (
        ["STATE_ASSEMBLY_DISTRICT", "STATE_SENATE_DISTRICT"] as const
      )
        .map((type) => declared(type)?.chamber)
        .filter((named): named is LocalizedText => !!named)
        .map((named) => inLanguage(named, language)),
    };
  }, [government, language, t]);
}
