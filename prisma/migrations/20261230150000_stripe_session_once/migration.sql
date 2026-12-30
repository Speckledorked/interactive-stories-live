-- Stripe can deliver the same payment event more than once. One ledger row
-- per checkout session, enforced here, means a repeat cannot credit twice.
ALTER TABLE "transactions" ADD COLUMN "stripeSessionId" TEXT;

-- Existing payments carry the session only in their description. If one was
-- already credited twice, the earliest row takes the id and the others stay
-- null, so the index below can still be built.
UPDATE "transactions" t
SET "stripeSessionId" = s.session
FROM (
  SELECT DISTINCT ON (session) id, session
  FROM (
    SELECT id, "createdAt", substring(description from '\(Session: (cs_[A-Za-z0-9_]+)\)') AS session
    FROM "transactions"
    WHERE type = 'CREDIT'
  ) parsed
  WHERE session IS NOT NULL
  ORDER BY session, "createdAt", id
) s
WHERE t.id = s.id;

CREATE UNIQUE INDEX "transactions_stripeSessionId_key" ON "transactions"("stripeSessionId");
