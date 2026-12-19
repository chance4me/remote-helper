-- Passwords are hashed in the browser now (scrypt, same settings): keep only sha256 of the scrypt key.
-- "scrypt$<salt>$<key>" -> "scrypt2$<salt>$<sha256(key)>" (base64). Every password keeps working.
UPDATE "users"
SET "password_hash" = 'scrypt2$' || split_part("password_hash", '$', 2) || '$' || encode(sha256(decode(split_part("password_hash", '$', 3), 'base64')), 'base64')
WHERE "password_hash" LIKE 'scrypt$%';
