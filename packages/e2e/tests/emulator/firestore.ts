/**
 * Firestore emulator access over its REST API, either as a signed-in user, with the security
 * rules enforced, or as the admin, with them bypassed.
 *
 * Paths are given relative to the database root (`boards/abc/tasks/xyz`), the same shape the
 * app's document references produce.
 */
import { type APIRequestContext, type APIResponse } from "@playwright/test";

import { EMULATOR_ADMIN_TOKEN, FIRESTORE_BASE, FIRESTORE_DATABASE } from "./constants";
import {
  type FirestoreValue,
  fromFirestoreFields,
  toFirestoreFields,
  toFirestoreValue,
} from "./firestore-value";

/**
 * How often {@link waitForDocument} re-reads. Short, because the emulator is local and the
 * triggers it waits on usually land within a few reads.
 */
const POLL_INTERVAL_MS = 250;

/**
 * The largest page the emulator is asked for when listing. Listing still follows page tokens, so
 * this only sets how many round trips a large collection takes.
 */
const LIST_PAGE_SIZE = 300;

/**
 * The calls a test makes against Firestore under one identity. Every call resolves to the raw
 * response rather than throwing, so a rules test can assert on the status it was answered with.
 */
export type FirestoreSession = {
  readonly get: (path: string) => Promise<APIResponse>;
  readonly list: (collectionPath: string) => Promise<APIResponse>;
  /**
   * Creates the document, or replaces it outright if it exists.
   */
  readonly set: (path: string, data: Record<string, unknown>) => Promise<APIResponse>;
  /**
   * Changes only the given top-level fields of a document that must already exist.
   */
  readonly update: (path: string, data: Record<string, unknown>) => Promise<APIResponse>;
  readonly delete: (path: string) => Promise<APIResponse>;
  /**
   * Creates the document, or replaces it outright if it exists, with each of `stampedFields` set
   * to the server's clock in the same write, the way the SDKs' `serverTimestamp()` is. A rule that
   * compares a field to `request.time` is satisfied only by a write made this way: a `Date` the
   * test picked is refused as a forgery, however close to now it is.
   */
  readonly setWithServerTime: (
    path: string,
    data: Record<string, unknown>,
    stampedFields: readonly string[],
  ) => Promise<APIResponse>;
  /**
   * Appends values to an array field, skipping any already present, the way the SDKs'
   * `arrayUnion` does. The rules see the resulting array, which is what makes this the honest
   * way to test a rule guarding a list such as a board's collaborators.
   */
  readonly arrayUnion: (
    path: string,
    field: string,
    values: readonly unknown[],
  ) => Promise<APIResponse>;
  /**
   * Writes several documents in one atomic commit. A rule that reads another document with
   * `get()` sees it as it was before the commit, not as the commit leaves it.
   */
  readonly commit: (
    documents: Readonly<Record<string, Record<string, unknown>>>,
  ) => Promise<APIResponse>;
  /**
   * Sets, changes and deletes documents in one atomic commit, the way a client's batched write
   * does. A rule that reads another document with `getAfter()` sees it as the whole commit leaves
   * it, which is what a write moving two documents together, such as a username and its claim,
   * needs in order to be tested as the client makes it.
   */
  readonly batch: (writes: BatchWrites) => Promise<APIResponse>;
};

/**
 * The writes one {@link FirestoreSession.batch} commits together, each keyed by document path.
 */
export type BatchWrites = {
  /**
   * Documents to create, or replace outright if they exist.
   */
  readonly set?: Readonly<Record<string, Record<string, unknown>>>;
  /**
   * Top-level fields to change on documents that must already exist.
   */
  readonly update?: Readonly<Record<string, Record<string, unknown>>>;
  readonly delete?: readonly string[];
};

const documentName = (path: string): string => `${FIRESTORE_DATABASE}/documents/${path}`;

const updateMaskQuery = (fieldPaths: readonly string[]): string =>
  fieldPaths.map((fieldPath) => `updateMask.fieldPaths=${encodeURIComponent(fieldPath)}`).join("&");

/**
 * How many times a write the emulator aborted is sent before its answer is taken as final.
 */
const WRITE_ATTEMPTS = 5;

/**
 * Sends a write again while the emulator aborts it, as the SDKs do, and resolves to the first
 * other answer, or the last one.
 *
 * The emulator aborts a write that waits too long for a document a transaction holds, before the
 * rules have looked at it. The functions hold documents in transactions as they book rooms, as
 * their scheduled runs go through every office, and as they clean up after a deleted board or
 * office, so under load a test's write can be aborted for reasons that have nothing to do with it.
 */
async function resendAborted(send: () => Promise<APIResponse>): Promise<APIResponse> {
  let response = await send();
  for (let attempt = 1; attempt < WRITE_ATTEMPTS; attempt++) {
    if (response.status() !== 409 || !(await response.text()).includes("ABORTED")) break;
    response = await send();
  }
  return response;
}

/**
 * Opens a session that authenticates every call with the given ID token, so the emulator
 * evaluates the security rules exactly as it would for that user's browser.
 */
export function firestoreAs(request: APIRequestContext, idToken: string): FirestoreSession {
  const headers = { Authorization: `Bearer ${idToken}` };
  const commitWrites = (writes: readonly unknown[]): Promise<APIResponse> =>
    resendAborted(() => request.post(`${FIRESTORE_BASE}:commit`, { headers, data: { writes } }));
  const batch = ({
    set = {},
    update = {},
    delete: deletes = [],
  }: BatchWrites): Promise<APIResponse> =>
    commitWrites([
      ...Object.entries(set).map(([path, data]) => ({
        update: { name: documentName(path), fields: toFirestoreFields(data) },
      })),
      ...Object.entries(update).map(([path, data]) => ({
        update: { name: documentName(path), fields: toFirestoreFields(data) },
        updateMask: { fieldPaths: Object.keys(data) },
        currentDocument: { exists: true },
      })),
      ...deletes.map((path) => ({ delete: documentName(path) })),
    ]);

  return {
    get: (path) => request.get(`${FIRESTORE_BASE}/${path}`, { headers }),
    list: (collectionPath) => request.get(`${FIRESTORE_BASE}/${collectionPath}`, { headers }),
    set: (path, data) =>
      resendAborted(() =>
        request.patch(`${FIRESTORE_BASE}/${path}`, {
          headers,
          data: { fields: toFirestoreFields(data) },
        }),
      ),
    update: (path, data) =>
      resendAborted(() =>
        request.patch(
          `${FIRESTORE_BASE}/${path}?${updateMaskQuery(Object.keys(data))}&currentDocument.exists=true`,
          { headers, data: { fields: toFirestoreFields(data) } },
        ),
      ),
    delete: (path) => resendAborted(() => request.delete(`${FIRESTORE_BASE}/${path}`, { headers })),
    setWithServerTime: (path, data, stampedFields) =>
      commitWrites([
        {
          update: { name: documentName(path), fields: toFirestoreFields(data) },
          updateTransforms: stampedFields.map((fieldPath) => ({
            fieldPath,
            setToServerValue: "REQUEST_TIME",
          })),
        },
      ]),
    arrayUnion: (path, field, values) =>
      commitWrites([
        {
          update: { name: documentName(path), fields: {} },
          updateMask: { fieldPaths: [] },
          updateTransforms: [
            {
              fieldPath: field,
              appendMissingElements: { values: values.map(toFirestoreValue) },
            },
          ],
          currentDocument: { exists: true },
        },
      ]),
    commit: (documents) => batch({ set: documents }),
    batch,
  };
}

/**
 * Opens a session as the emulator's admin, which the security rules never apply to.
 */
export function firestoreAdmin(request: APIRequestContext): FirestoreSession {
  return firestoreAs(request, EMULATOR_ADMIN_TOKEN);
}

/**
 * Throws with the emulator's own explanation when a call that seeding or cleanup depends on did
 * not succeed, so a broken setup step fails at that step rather than as a puzzling assertion
 * further down.
 */
export async function assertOk(response: APIResponse, action: string): Promise<void> {
  if (!response.ok()) {
    throw new Error(`Failed to ${action}: ${response.status()} - ${await response.text()}`);
  }
}

/**
 * Writes several documents in one commit as the admin, so a test never sees a board without its
 * lists, or a room without its office.
 */
export async function seedDocuments(
  request: APIRequestContext,
  documents: Readonly<Record<string, Record<string, unknown>>>,
): Promise<void> {
  await assertOk(
    await firestoreAdmin(request).commit(documents),
    `seed ${Object.keys(documents).join(", ")}`,
  );
}

/**
 * Reads a document as the admin and unwraps its fields. Resolves to `undefined` when the
 * document does not exist.
 *
 * @typeParam T - The shape the caller expects. Nothing checks it: integers come back as numbers
 *   and timestamps as `Date`s, whatever the model declares.
 */
export async function readDocument<T>(
  request: APIRequestContext,
  path: string,
): Promise<T | undefined> {
  const response = await firestoreAdmin(request).get(path);
  if (response.status() === 404) return undefined;
  await assertOk(response, `read ${path}`);

  const { fields } = (await response.json()) as {
    fields?: Record<string, FirestoreValue>;
  };
  return fromFirestoreFields(fields) as T;
}

/**
 * Re-reads a document until it exists and satisfies `predicate`, then resolves to it. This is
 * how a test waits on a Cloud Function trigger, whose writes land some time after the write
 * that fired it.
 *
 * @throws When `timeout` passes first, naming the document that never arrived.
 */
export async function waitForDocument<T>(
  request: APIRequestContext,
  path: string,
  {
    predicate = () => true,
    timeout,
  }: { readonly predicate?: (data: T) => boolean; readonly timeout: number },
): Promise<T> {
  const deadline = Date.now() + timeout;

  for (;;) {
    const data = await readDocument<T>(request, path);
    if (data !== undefined && predicate(data)) return data;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${path}`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/**
 * Lists the IDs of every document in a collection, including "missing" ones: documents that
 * were deleted, or never written, but still have sub-collections beneath them. A plain listing
 * skips those, which is how a cleanup that only deletes what it lists leaves data behind.
 */
export async function listDocumentIds(
  request: APIRequestContext,
  collectionPath: string,
): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;

  do {
    const response = await request.get(`${FIRESTORE_BASE}/${collectionPath}`, {
      headers: { Authorization: `Bearer ${EMULATOR_ADMIN_TOKEN}` },
      params: {
        pageSize: LIST_PAGE_SIZE,
        showMissing: true,
        ...(pageToken ? { pageToken } : {}),
      },
    });
    await assertOk(response, `list ${collectionPath}`);

    const page = (await response.json()) as {
      documents?: { name: string }[];
      nextPageToken?: string;
    };
    ids.push(...(page.documents ?? []).map(({ name }) => name.split("/").pop() ?? ""));
    pageToken = page.nextPageToken;
  } while (pageToken);

  return ids;
}

/**
 * One condition of a {@link queryDocuments} query, as the REST API's field filter names it.
 */
export type FieldFilter = {
  readonly fieldPath: string;
  readonly op: "EQUAL" | "ARRAY_CONTAINS" | "ARRAY_CONTAINS_ANY" | "IN";
  readonly value: unknown;
};

/**
 * A document a query matched: where it is, and its data unwrapped.
 */
export type QueriedDocument<T> = {
  readonly id: string;
  /**
   * Relative to the database root, the shape every other helper takes.
   */
  readonly path: string;
  readonly data: T;
};

/**
 * Reads, as the admin, every document in a collection that meets all of `filters`. The collection
 * is a top-level one, or one under `parent` (`offices/abc` for that office's bookings), or, with
 * `group`, every collection of that name wherever it sits. Asked of the emulator as a query
 * rather than read back document by document, so finding one account's boards costs the same
 * however many boards the other workers' accounts hold.
 */
export async function queryDocuments<T>(
  request: APIRequestContext,
  collectionId: string,
  filters: readonly FieldFilter[],
  { parent, group = false }: { readonly parent?: string; readonly group?: boolean } = {},
): Promise<QueriedDocument<T>[]> {
  const where = filters.map(({ fieldPath, op, value }) => ({
    fieldFilter: { field: { fieldPath }, op, value: toFirestoreValue(value) },
  }));
  const response = await request.post(`${FIRESTORE_BASE}${parent ? `/${parent}` : ""}:runQuery`, {
    headers: { Authorization: `Bearer ${EMULATOR_ADMIN_TOKEN}` },
    data: {
      structuredQuery: {
        from: [{ collectionId, allDescendants: group }],
        ...(where.length === 0
          ? {}
          : where.length === 1
            ? { where: where[0] }
            : { where: { compositeFilter: { op: "AND", filters: where } } }),
      },
    },
  });
  await assertOk(response, `query ${collectionId}`);

  // A query with no match answers with one result that carries no document.
  const results = (await response.json()) as {
    document?: { name: string; fields?: Record<string, FirestoreValue> };
  }[];
  const prefix = `${FIRESTORE_DATABASE}/documents/`;
  return results.flatMap(({ document }) => {
    if (!document) return [];
    const path = document.name.slice(document.name.indexOf(prefix) + prefix.length);
    return [
      {
        id: path.split("/").pop() ?? "",
        path,
        data: fromFirestoreFields(document.fields) as T,
      },
    ];
  });
}

/**
 * Deletes a document together with every sub-collection beneath it, at any depth.
 *
 * The REST API never cascades: deleting a document leaves its sub-collections in place, where a
 * later test's query would still find them. The emulator is asked which sub-collections exist
 * rather than being told, so a sub-collection added to the data model is cleaned up without
 * anyone having to remember this function.
 */
export async function deleteDocumentTree(request: APIRequestContext, path: string): Promise<void> {
  const headers = { Authorization: `Bearer ${EMULATOR_ADMIN_TOKEN}` };
  const response = await request.post(`${FIRESTORE_BASE}/${path}:listCollectionIds`, {
    headers,
    data: {},
  });
  await assertOk(response, `list the sub-collections of ${path}`);
  const { collectionIds = [] } = (await response.json()) as {
    collectionIds?: string[];
  };

  await Promise.all(
    collectionIds.map(async (collectionId) => {
      const collectionPath = `${path}/${collectionId}`;
      const ids = await listDocumentIds(request, collectionPath);
      await Promise.all(ids.map((id) => deleteDocumentTree(request, `${collectionPath}/${id}`)));
    }),
  );

  await assertOk(await firestoreAdmin(request).delete(path), `delete ${path}`);
}
