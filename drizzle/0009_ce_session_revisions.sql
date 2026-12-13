ALTER TABLE "ce_sessions" ADD COLUMN "revision_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- The frontloaded import tagged uncounted workbook sets with this exact range.
-- A bare target of one is not sufficient evidence of a placeholder.
-- Bebop's bulk resource normalization moved the imported source names into
-- the range field. Match that one audited timestamp and the original
-- (chapter code, resource text fingerprint) pairs from the frontloaded seed.
WITH normalized_import (chapter_code, resource_fingerprint) AS (
  VALUES
    ('CE-01', '5e7bfbde2a19dc8ab70f82b17e953bea'),
    ('CE-02', '30272a74965ef936e68a81a43cbb51d8'),
    ('CE-03', '197600742b582fb302dc8126505c7ff1'),
    ('CE-04', '8b2986daf337c676b597ec86985255e9'),
    ('CE-05', '162cea3505cda4d6660d8e7015dfffd2'),
    ('CE-06', 'fea7d5154c2f1c146f36773e0b4ef1f0'),
    ('CE-07', '3015389cdc028bb8e0e716f3b3057840'),
    ('CE-08', '88533a603aff23b60ba3e0d01f1c2054'),
    ('CE-09', '577201d68a848acd0206828ee1ef43e9'),
    ('CE-10', 'bd3b843064f75a1f8bf5f60c2d50763f'),
    ('CE-11', '8134aaa18981987f3043d05dfe6ab03d'),
    ('CE-12', 'cd07a38a64de959e06550c9e6c2d36f8'),
    ('CE-13', 'aa570d263faf77782036232d781abb9b'),
    ('CE-14', '3c6ce752791800dad604adf56d43ccd5'),
    ('CE-15', 'aa8ddd987b16146facbb3c5500cf4206'),
    ('CE-16', '36dae1003cbcaeaf8e2d3cfd7421786f'),
    ('CE-17', 'bfd0b6a9cabd3cfe749b5ec19ddd5c16'),
    ('CE-18', '14d387ed07b598207576df968c4d2e5b'),
    ('CE-19', '84730f0a2e35af26e2ce0c202ea423e8'),
    ('CE-20', '37f2f7c6be80496bad824db6a0c7d637'),
    ('CE-21', 'b1c8356d4d9210ecf6e88ddf618ff9a7'),
    ('CE-22', '6153d9918e1476f9ff35ee73395bab6d'),
    ('CE-23', 'b2e6dda35d8e58deb31a4e090575e7df'),
    ('CE-24', '9a054fd8ad6dee777f9c807c2b6bde43'),
    ('CE-25', '05ab6dea557de5a2647826b0897a8e7a'),
    ('CE-26', '7a0d6424df3c63c8c2a0a039913b41f0'),
    ('CE-27', '2f8a7ff2b795cc752564995bb37c6606'),
    ('CE-28', '2d5e81226cb439315b882af6ea7142e1'),
    ('CE-29', '9f1e367616942fadc290ab4e503e0301'),
    ('CE-30', '85b495e3079abf734621015f41919dd2'),
    ('CE-31', '911dcca94af92594f29cfff6943e80a9'),
    ('CE-32', 'a421e8ad5542dfee05befdfaddf4f18e'),
    ('CE-33', '85f7e1e4d9b09de00902271b7a847f30'),
    ('CE-34', 'c5cc539b71944ff193c3bf826841b3dc'),
    ('CE-35', '2d5e81226cb439315b882af6ea7142e1'),
    ('CE-36', '52db5db88489b5104f61e1bcc928a299')
)
UPDATE "ce_assignments" AS a
SET "target_count" = 50, "updated_at" = now()
FROM "ce_chapters" AS c
WHERE a."chapter_id" = c."id"
  AND a."milestone_id" = c."milestone_id"
  AND a."kind" = 'workbook'
  AND a."pass_number" = 1
  AND c."current_pass" = 1
  AND c."first_pass_completed_on" IS NULL
  AND a."target_count" = 1
  AND a."completed_count" = 0
  AND (
    (
      a."item_range" = 'One chapter set; exact question range to bookmark in the selected edition'
      AND a."created_at" = a."updated_at"
    )
    OR (
      a."updated_at" = TIMESTAMPTZ '2026-12-11 19:44:23.801862+00'
      AND EXISTS (
        SELECT 1 FROM normalized_import AS n
        WHERE n.chapter_code = c."code"
          AND n.resource_fingerprint IN (md5(a."item_range"), md5(a."resource_name"))
      )
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM "ce_session_items" AS i WHERE i."assignment_id" = a."id"
  );
