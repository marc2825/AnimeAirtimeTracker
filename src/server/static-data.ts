import type { Client } from "pg";

import { seasonOfAnimeDate, seasonOrdinal } from "@/domain/season";
import { animeWeekStart, toAnimeTime } from "@/domain/time";
import { FINAL, NEW, NOTE, RERUN, type Group, type Groups, type Title, type WeekRow } from "@/static/format";

/** Explicit allow-list. Raw responses, revisions, notes for operators and run errors stay in the private dump. */
export async function publicRows(client: Client) {
  const titles = (await client.query<Title>(`
    SELECT id, slug, name, "shortName", yomi, "nameEn", "sourceCategory", "detailsFetchedAt" IS NOT NULL AS known,
      dense_rank() OVER (ORDER BY name)::int AS "nameOrder",
      row_number() OVER (ORDER BY COALESCE(yomi, name), id)::int AS "readingOrder"
    FROM "Title" ORDER BY id`)).rows;
  const weeks = new Map<string, WeekRow[]>();
  const buckets = new Map<number, Map<string, Group>>();
  await client.query("BEGIN READ ONLY");
  try {
    await client.query(`DECLARE schedule NO SCROLL CURSOR FOR
      SELECT b.id, b."titleId", b."channelId",
        (EXTRACT(epoch FROM b."startAt") * 1000)::float8, (EXTRACT(epoch FROM b."endAt") * 1000)::float8,
        b."durationMinutes", b."flagNew"::int * ${NEW} + b."flagFinal"::int * ${FINAL} +
        b."flagNote"::int * ${NOTE} + b."isRerun"::int * ${RERUN}, b."rerunBasis"::text,
        b."episodeNumber", b."episodeLabel", coalesce(b.subtitle, s.subtitle), b.comment
      FROM "Broadcast" b LEFT JOIN "TitleSubtitle" s ON s."titleId" = b."titleId" AND s."episodeNumber" = b."episodeNumber"
      WHERE NOT b.deleted AND b."missingSince" IS NULL
      ORDER BY b."startAt", b."channelId", b.id`);
    while (true) {
      const { rows } = await client.query<WeekRow>({ text: "FETCH 10000 FROM schedule", rowMode: "array" });
      if (!rows.length) break;
      for (const row of rows) {
        const [, title, channel, start, , duration, flags] = row;
        const { animeDate, weekday, animeMinute } = toAnimeTime(new Date(start));
        const week = animeWeekStart(animeDate);
        if (!weeks.has(week)) weeks.set(week, []);
        weeks.get(week)!.push(row);
        const ordinal = seasonOrdinal(seasonOfAnimeDate(animeDate));
        if (!buckets.has(ordinal)) buckets.set(ordinal, new Map());
        const bucket = buckets.get(ordinal)!;
        const key = [title, channel, weekday, animeMinute, duration, flags & RERUN].join("/");
        const group = bucket.get(key) ?? [title, channel, weekday, animeMinute, duration, flags & RERUN, 0, start, start, 0];
        group[6]++;
        group[8] = start;
        group[9] |= flags & NEW;
        bucket.set(key, group);
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  const groups: Groups = Object.fromEntries([...buckets].map(([key, rows]) => [key, [...rows.values()]]));
  return { titles, weeks, groups };
}
