-- The two steps before a purchase. The purchase itself is already recorded in transactions.
ALTER TYPE "AnalyticsEventType" ADD VALUE 'PAYWALL_SHOWN';
ALTER TYPE "AnalyticsEventType" ADD VALUE 'CHECKOUT_STARTED';
