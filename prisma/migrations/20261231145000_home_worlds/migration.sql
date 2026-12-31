-- Places on another world than the one the story is set in, and who comes
-- from there. Null is the story's own world, which is where everything is now.
ALTER TABLE "Location" ADD COLUMN "world" TEXT;
ALTER TABLE "Character" ADD COLUMN "homeland" TEXT;
ALTER TABLE "Character" ADD COLUMN "homeWorld" TEXT;
