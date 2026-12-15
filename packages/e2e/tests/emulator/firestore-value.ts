/**
 * Runtime conversion between plain values and the Firestore REST API's typed envelopes.
 *
 * The REST API wraps every value in an envelope naming its type (`{ stringValue: … }`,
 * `{ integerValue: … }`, and so on). `FirebaseRequest` checks hand-written envelopes at
 * compile time; these functions build and unpack them instead, so a helper can seed or read a
 * document by writing the object the app itself would.
 */

/**
 * One value in the REST API's wire format.
 */
export type FirestoreValue =
  | { readonly nullValue: null }
  | { readonly booleanValue: boolean }
  | { readonly integerValue: string }
  | { readonly doubleValue: number }
  | { readonly stringValue: string }
  | { readonly timestampValue: string }
  | { readonly arrayValue: { readonly values?: FirestoreValue[] } }
  | {
      readonly mapValue: {
        readonly fields?: Record<string, FirestoreValue>;
      };
    };

/**
 * A model as a seed spells it: every Firestore `Timestamp` in it is given as a `Date`, which
 * {@link toFirestoreValue} stores as a timestamp. Typing a seed this way keeps it checked against
 * the model it stands in for, without the Firestore SDK a real `Timestamp` would need.
 */
export type SeedData<T> = T extends Date
  ? Date
  : T extends { toDate(): Date }
    ? Date
    : T extends readonly (infer U)[]
      ? SeedData<U>[]
      : T extends object
        ? { [K in keyof T]: SeedData<T[K]> }
        : T;

/**
 * Wraps a plain value in the envelope for its type.
 *
 * Whole numbers become integers and every other number a double, matching how the client SDKs
 * store a JavaScript number. A `Date` becomes a timestamp. Properties holding `undefined` are
 * dropped, the way the SDKs drop them when asked to ignore undefined properties, rather than
 * being stored as null.
 *
 * @throws When given a value the REST API has no envelope for, such as a function, so a seed
 *   that passes the wrong thing fails where it is written rather than as a confusing rules error.
 */
export function toFirestoreValue(value: unknown): FirestoreValue {
  if (value === null) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }

  switch (typeof value) {
    case "boolean":
      return { booleanValue: value };
    case "number":
      return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    case "string":
      return { stringValue: value };
    case "object":
      return {
        mapValue: {
          fields: toFirestoreFields(value as Record<string, unknown>),
        },
      };
    default:
      throw new Error(`Cannot store a ${typeof value} in Firestore`);
  }
}

/**
 * Wraps every property of a document's data, for the `fields` of a REST request.
 */
export function toFirestoreFields(data: Record<string, unknown>): Record<string, FirestoreValue> {
  return Object.fromEntries(
    Object.entries(data)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, toFirestoreValue(value)]),
  );
}

/**
 * Unwraps an envelope back into a plain value. Integers come back as numbers and timestamps as
 * `Date`s, the reverse of {@link toFirestoreValue}.
 */
export function fromFirestoreValue(value: FirestoreValue): unknown {
  if ("nullValue" in value) return null;
  if ("booleanValue" in value) return value.booleanValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return value.doubleValue;
  if ("stringValue" in value) return value.stringValue;
  if ("timestampValue" in value) return new Date(value.timestampValue);
  if ("arrayValue" in value) {
    return (value.arrayValue.values ?? []).map(fromFirestoreValue);
  }
  return fromFirestoreFields(value.mapValue.fields);
}

/**
 * Unwraps the `fields` of a REST response into the document's plain data.
 */
export function fromFirestoreFields(
  fields: Record<string, FirestoreValue> = {},
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, fromFirestoreValue(value)]),
  );
}
