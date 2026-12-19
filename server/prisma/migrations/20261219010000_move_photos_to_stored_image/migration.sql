-- Move existing photo text off the User / Post rows into StoredImage and leave
-- the short marker behind. Nothing is deleted: every photo is copied first.
-- The version in the marker matches the one already in served avatar links,
-- so cached links keep working.
INSERT INTO "StoredImage" ("id", "data")
SELECT 'avatar:' || "id", "avatarUrl" FROM "User" WHERE "avatarUrl" LIKE 'data:%'
ON CONFLICT ("id") DO UPDATE SET "data" = EXCLUDED."data", "updatedAt" = CURRENT_TIMESTAMP;

UPDATE "User"
SET "avatarUrl" = 'stored:' || char_length("avatarUrl") || regexp_replace(right("avatarUrl", 10), '[^A-Za-z0-9]', '', 'g')
WHERE "avatarUrl" LIKE 'data:%';

INSERT INTO "StoredImage" ("id", "data")
SELECT 'post:' || "id", "imageUrl" FROM "Post" WHERE "imageUrl" LIKE 'data:%'
ON CONFLICT ("id") DO UPDATE SET "data" = EXCLUDED."data", "updatedAt" = CURRENT_TIMESTAMP;

UPDATE "Post" SET "imageUrl" = 'stored:' WHERE "imageUrl" LIKE 'data:%';
