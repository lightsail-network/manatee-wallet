// A compile-time guard: field names anywhere in the stored records that look
// like secrets. StoredRecords must have none (see the end of records.ts), so
// adding, say, a `prfOutput` or `feeSecretKey` field to a record does not
// compile. The runtime test in secrets.test.ts checks the same words on
// complete sample records.

/** Lower-case parts of a field name that mean the field holds a secret. */
export const SECRET_WORDS = ['prf', 'secret', 'seed', 'private', 'mnemonic', 'words', 'phrase', 'feekey', 'signingkey', 'password'] as const;
type SecretWord = (typeof SECRET_WORDS)[number];

/** Names that contain such a word but are public: a network's passphrase is its published name. */
export const PUBLIC_NAMES = ['networkPassphrase'] as const;
type PublicName = (typeof PUBLIC_NAMES)[number];

type LooksSecret<K> = K extends PublicName ? never : K extends string ? (Lowercase<K> extends `${string}${SecretWord}${string}` ? K : never) : never;

/** The secret-looking field names in T, at any depth (through arrays and unions). */
export type SecretFieldNames<T> = T extends readonly (infer E)[]
  ? SecretFieldNames<E>
  : T extends object
    ? { [K in keyof T]-?: LooksSecret<K> | SecretFieldNames<T[K]> }[keyof T]
    : never;

/** Compiles only when T is never. */
export type AssertNone<T extends never> = T;
