ALTER TABLE "User"
  ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "passwordResetTokenHash" TEXT,
  ADD COLUMN "passwordResetExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "User_passwordResetTokenHash_key" ON "User" ("passwordResetTokenHash");
CREATE INDEX "User_email_lower_idx" ON "User" (lower("email"));

CREATE FUNCTION clear_user_password_reset() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."email" IS DISTINCT FROM OLD."email"
    OR NEW."password" IS DISTINCT FROM OLD."password" THEN
    NEW."passwordResetTokenHash" := NULL;
    NEW."passwordResetExpiresAt" := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER clear_user_password_reset
  BEFORE UPDATE OF "email", "password" ON "User"
  FOR EACH ROW EXECUTE FUNCTION clear_user_password_reset();
