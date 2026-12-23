-- Native push device tokens, for the app wrapper.
--
-- Deliberately NOT stored in push_subscriptions. Web Push is a URL endpoint
-- plus two encryption keys (p256dh, auth), all three required and all three
-- meaningless to APNs/FCM; native push is one opaque device token. Widening
-- the web-push row to carry both would make its required columns nullable
-- and leave every reader guessing which kind of row it holds.
CREATE TYPE "DevicePlatform" AS ENUM ('IOS', 'ANDROID');

CREATE TABLE "device_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    -- The registration token from the device. Unique: re-registering the
    -- same device updates its row rather than accumulating duplicates that
    -- would each deliver a copy of every notification.
    "token" TEXT NOT NULL,
    "platform" "DevicePlatform" NOT NULL,
    -- Which build registered it, for diagnosing a delivery problem that
    -- only affects one release. Nullable: an older shell may not send it.
    "appVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "device_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "device_tokens_token_key" ON "device_tokens"("token");
CREATE INDEX "device_tokens_userId_idx" ON "device_tokens"("userId");

ALTER TABLE "device_tokens" ADD CONSTRAINT "device_tokens_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
