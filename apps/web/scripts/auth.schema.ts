import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { authOptions } from "../src/server/auth/options.ts";

export const auth = betterAuth(
  authOptions(
    {
      origin: "https://schema.invalid",
      secret: "schema-generation-only-not-a-secret-000000",
      database: undefined,
      fetchClientMetadataResource: () => {
        throw new Error("not used during schema generation");
      },
    },
    [passkey({ rpID: "schema.invalid", origin: ["https://schema.invalid"] })],
  ),
);
