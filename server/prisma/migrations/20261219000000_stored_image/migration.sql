-- Additive: photo bytes move off the User / Post rows into their own table.
-- This step only creates the table; existing photos are moved by the next
-- migration, once the code that reads both layouts is running everywhere.
CREATE TABLE "StoredImage" (
    "id" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoredImage_pkey" PRIMARY KEY ("id")
);
