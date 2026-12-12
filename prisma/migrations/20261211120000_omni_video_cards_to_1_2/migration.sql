-- Google retired Gemini Omni 1.1 Flash on 2026-12-10 and answers its requests
-- with Gemini Omni 1.2 Flash, at 1.2's rates. A card runs on the model it
-- carries, never swapped, so a card saved on 1.1 would only be refused. Video
-- cards on 1.1 move to 1.2; only the model id changes: resolution, aspect,
-- seed, guidance and strength stay, and so does the card's length (1.1's 3 to
-- 10 s all fit 1.2's 3 to 15). Outputs and job history keep the model that
-- made them. Backed up and rehearsed on a copy first.
UPDATE "Card"
SET "model" = "model" || '{"model": "gemini-omni-1.2-flash"}'::jsonb
WHERE "type" = 'video'
  AND "model"->>'provider' = 'google'
  AND "model"->>'model' = 'gemini-omni-1.1-flash';
