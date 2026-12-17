import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ScheduledEvent } from "firebase-functions/v2/scheduler";
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import type { EscalationContact } from "@blotch/model";

vi.mock("firebase-functions/v2", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("firebase-functions/v2/scheduler", () => ({
  onSchedule: (
    _opts: unknown,
    handler: (event: ScheduledEvent) => Promise<void>,
  ) => handler,
}));

vi.mock("../firebase", () => ({ getDb: vi.fn() }));

// Avoid loading the real Twilio SDK / defineSecret at import time; most tests
// pass the handler a spy sender in deps.
vi.mock("../notifications/whatsapp", () => ({
  TWILIO_ACCOUNT_SID: {},
  TWILIO_AUTH_TOKEN: {},
  TWILIO_WHATSAPP_FROM: {},
  sendWhatsApp: vi.fn(),
}));

import { logger } from "firebase-functions/v2";
import { getDb } from "../firebase";
import { sendWhatsApp } from "../notifications/whatsapp";
import {
  escalatePastDue,
  nextEscalationLevel,
  runEscalatePastDue,
} from "./escalate-past-due";

function makeEvent(): ScheduledEvent {
  return {
    scheduleTime: "2026-08-06T09:00:00Z",
    jobName: "escalatePastDue",
  } as ScheduledEvent;
}

// Minimal Firestore Timestamp stand-in — the handler only calls toMillis/toDate.
function ts(millis: number) {
  return {
    toMillis: () => millis,
    toDate: () => new Date(millis),
    seconds: Math.floor(millis / 1000),
    nanoseconds: 0,
  };
}

const HOUR = 3_600_000;
const past = () => ts(Date.now() - 24 * HOUR);
const future = () => ts(Date.now() + 24 * HOUR);

type FakeTaskInput = {
  id: string;
  boardId: string;
  data: Record<string, unknown>;
};

type FakeDoc = {
  id: string;
  data: () => Record<string, unknown>;
  ref: {
    parent: { parent: { id: string } | null };
    update: ReturnType<typeof vi.fn>;
  };
};

type Data = Record<string, unknown>;

type Write = { op: "set" | "update"; path: string; data: Data };

/**
 * A Firestore holding the given tasks, boards, escalation settings and
 * profiles. It applies the batches the handler commits, and records every
 * document read and batched write.
 */
function makeDb(opts: {
  tasks: FakeTaskInput[];
  boards?: Record<string, string>;
  /** The contacts in each person's escalation settings, by uid. */
  contacts?: Record<string, EscalationContact[]>;
  /** Profiles by uid, which can still hold contacts of their own. */
  profiles?: Record<string, Data>;
  /** What every batch commit throws, if anything. */
  commitError?: unknown;
}) {
  const docs = new Map<string, FakeDoc>();
  const taskDocs: FakeDoc[] = opts.tasks.map((t) => {
    const doc: FakeDoc = {
      id: t.id,
      data: () => t.data,
      ref: {
        parent: { parent: { id: t.boardId } },
        update: vi.fn(async () => undefined),
      },
    };
    docs.set(t.id, doc);
    return doc;
  });

  const store = new Map<string, Data>();
  for (const [id, title] of Object.entries(opts.boards ?? {})) {
    store.set(`boards/${id}`, { title });
  }
  for (const [uid, contacts] of Object.entries(opts.contacts ?? {})) {
    store.set(`users/${uid}/private/escalation`, { contacts });
  }
  for (const [uid, profile] of Object.entries(opts.profiles ?? {})) {
    store.set(`users/${uid}`, profile);
  }

  const reads: string[] = [];
  const writes: Write[] = [];

  const ref = (path: string) => ({
    path,
    get: async () => {
      reads.push(path);
      const data = store.get(path);
      return { exists: data !== undefined, data: () => data };
    },
  });

  function apply(write: Write) {
    const next: Data = write.op === "set" ? {} : { ...store.get(write.path) };
    for (const [key, value] of Object.entries(write.data)) {
      if (value === FieldValue.delete()) delete next[key];
      else next[key] = value;
    }
    store.set(write.path, next);
    writes.push(write);
  }

  const db = {
    collectionGroup: (_name: string) => ({
      where: (..._args: unknown[]) => ({
        get: async () => ({ docs: taskDocs }),
      }),
    }),
    collection: (name: string) => ({
      doc: (id: string) => ref(`${name}/${id}`),
    }),
    doc: (path: string) => ref(path),
    batch: () => {
      const pending: Write[] = [];
      const batch = {
        set: (target: { path: string }, data: Data) => {
          pending.push({ op: "set", path: target.path, data });
          return batch;
        },
        update: (target: { path: string }, data: Data) => {
          pending.push({ op: "update", path: target.path, data });
          return batch;
        },
        commit: async () => {
          if (opts.commitError !== undefined) throw opts.commitError;
          pending.forEach(apply);
        },
      };
      return batch;
    },
  } as unknown as Firestore;

  return { db, docs, store, reads, writes };
}

/** A spy standing in for the WhatsApp sender. */
const sender = () => vi.fn(async (_to: string, _body: string) => undefined);

/** Task `t1` on board `b1`, a day overdue and not yet escalated. */
const overdue = (assignedTo: string[], data: Data = {}): FakeTaskInput => ({
  id: "t1",
  boardId: "b1",
  data: {
    title: "Ship it",
    dueDate: past(),
    escalation: "none",
    assignedTo,
    ...data,
  },
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("nextEscalationLevel", () => {
  it("steps up one level at a time and caps at level-3", () => {
    expect(nextEscalationLevel(undefined)).toBe("level-1");
    expect(nextEscalationLevel("none")).toBe("level-1");
    expect(nextEscalationLevel("level-1")).toBe("level-2");
    expect(nextEscalationLevel("level-2")).toBe("level-3");
    expect(nextEscalationLevel("level-3")).toBeNull();
  });

  it("returns null for an unknown value", () => {
    expect(nextEscalationLevel("bogus" as unknown as undefined)).toBeNull();
  });
});

describe("runEscalatePastDue", () => {
  it("escalates an overdue task and messages only the new level's contacts", async () => {
    const send = sender();
    const { db, docs } = makeDb({
      tasks: [overdue(["u1"], { calendarSyncEnabled: false })],
      boards: { b1: "Roadmap" },
      contacts: {
        u1: [
          { name: "Me", number: "+111", escalation: "level-1" },
          { name: "Boss", number: "+222", escalation: "level-2" },
        ],
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      "+111",
      expect.stringContaining("level-1"),
    );
    expect(send).toHaveBeenCalledWith(
      "+111",
      expect.stringContaining("Roadmap"),
    );
    expect(docs.get("t1")!.ref.update).toHaveBeenCalledWith(
      expect.objectContaining({ escalation: "level-1" }),
    );
  });

  it("skips archived, not-yet-due, and already-max tickets", async () => {
    const send = sender();
    const { db, docs } = makeDb({
      tasks: [
        {
          id: "done",
          boardId: "b1",
          data: {
            title: "Done",
            dueDate: past(),
            archive: true,
            assignedTo: ["u1"],
          },
        },
        {
          id: "future",
          boardId: "b1",
          data: {
            title: "Later",
            dueDate: future(),
            escalation: "none",
            assignedTo: ["u1"],
          },
        },
        {
          id: "maxed",
          boardId: "b1",
          data: {
            title: "Maxed",
            dueDate: past(),
            escalation: "level-3",
            assignedTo: ["u1"],
          },
        },
      ],
      contacts: {
        u1: [{ name: "Me", number: "+111", escalation: "level-1" }],
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).not.toHaveBeenCalled();
    expect(docs.get("done")!.ref.update).not.toHaveBeenCalled();
    expect(docs.get("future")!.ref.update).not.toHaveBeenCalled();
    expect(docs.get("maxed")!.ref.update).not.toHaveBeenCalled();
  });

  it("de-dupes the same number across multiple assignees", async () => {
    const send = sender();
    const { db } = makeDb({
      tasks: [overdue(["u1", "u2"])],
      contacts: {
        u1: [{ name: "A", number: "+111", escalation: "level-1" }],
        u2: [{ name: "B", number: "+111", escalation: "level-1" }],
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("+111", expect.any(String));
  });

  it("bumps the level and warns when no contact is configured for it", async () => {
    const send = sender();
    const { db, docs } = makeDb({
      tasks: [overdue(["u1"])],
      // Only a level-2 contact — nothing matches the level-1 bump.
      contacts: {
        u1: [{ name: "Boss", number: "+222", escalation: "level-2" }],
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      "No escalation contacts configured for level",
      expect.objectContaining({ taskId: "t1", level: "level-1" }),
    );
    expect(docs.get("t1")!.ref.update).toHaveBeenCalledWith(
      expect.objectContaining({ escalation: "level-1" }),
    );
  });

  it("finds no contacts for someone without settings or contacts on their profile", async () => {
    const send = sender();
    const { db, store, writes } = makeDb({
      tasks: [overdue(["u1", "u2", "u3"])],
      profiles: { u2: { email: "u2@example.com", displayName: "U2" } },
    });
    // Settings without contacts, a profile without any, and no profile at all.
    store.set("users/u1/private/escalation", {});

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      "No escalation contacts configured for level",
      expect.objectContaining({ taskId: "t1" }),
    );
  });

  it("reads contacts from the person's settings, never from their profile", async () => {
    const send = sender();
    const { db, reads } = makeDb({
      tasks: [overdue(["u1"])],
      contacts: {
        u1: [{ name: "Me", number: "+111", escalation: "level-1" }],
      },
      profiles: {
        u1: {
          email: "u1@example.com",
          escalationContacts: [
            { name: "Stale", number: "+999", escalation: "level-1" },
          ],
        },
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("+111", expect.any(String));
    expect(reads).not.toContain("users/u1");
  });

  it("moves contacts still on a profile into the settings, off the profile", async () => {
    const send = sender();
    const legacy: EscalationContact[] = [
      { name: "Me", number: "+111", escalation: "level-1" },
    ];
    const { db, store, writes } = makeDb({
      tasks: [overdue(["u1"])],
      profiles: {
        u1: {
          email: "u1@example.com",
          displayName: "U1",
          escalationContacts: legacy,
        },
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).toHaveBeenCalledWith("+111", expect.any(String));
    expect(writes).toEqual([
      {
        op: "set",
        path: "users/u1/private/escalation",
        data: { contacts: legacy },
      },
      {
        op: "update",
        path: "users/u1",
        data: { escalationContacts: FieldValue.delete() },
      },
    ]);
    expect(store.get("users/u1")).toEqual({
      email: "u1@example.com",
      displayName: "U1",
    });

    // The next run finds them in the settings, with nothing left to move.
    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(send).toHaveBeenCalledTimes(2);
    expect(writes).toHaveLength(2);
  });

  it.each([
    [new Error("unavailable"), "unavailable"],
    ["boom", "boom"],
  ])(
    "logs a failed move (%s) and still messages the contacts",
    async (commitError, logged) => {
      const send = sender();
      const { db, docs, store } = makeDb({
        tasks: [overdue(["u1"])],
        profiles: {
          u1: {
            escalationContacts: [
              { name: "Me", number: "+111", escalation: "level-1" },
            ],
          },
        },
        commitError,
      });

      await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

      expect(logger.error).toHaveBeenCalledWith(
        "Failed to move escalation contacts off a profile",
        { uid: "u1", error: logged },
      );
      expect(send).toHaveBeenCalledWith("+111", expect.any(String));
      expect(store.has("users/u1/private/escalation")).toBe(false);
      expect(docs.get("t1")!.ref.update).toHaveBeenCalledWith(
        expect.objectContaining({ escalation: "level-1" }),
      );
    },
  );

  it("reads each board and each assignee's contacts once per run", async () => {
    const send = sender();
    const { db, reads } = makeDb({
      tasks: [
        overdue(["u1"], { title: "First" }),
        { ...overdue(["u1"], { title: "Second" }), id: "t2" },
      ],
      boards: { b1: "Cached" },
      contacts: {
        u1: [{ name: "Me", number: "+111", escalation: "level-1" }],
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(reads.filter((path) => path === "boards/b1")).toHaveLength(1);
    expect(
      reads.filter((path) => path === "users/u1/private/escalation"),
    ).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(2);
    for (const call of send.mock.calls) {
      expect(call[1]).toContain("Cached");
    }
  });

  it("escalates a task with no one assigned, with nobody to message", async () => {
    const send = sender();
    const { db, docs } = makeDb({ tasks: [overdue([], { assignedTo: undefined })] });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(docs.get("t1")!.ref.update).toHaveBeenCalledWith(
      expect.objectContaining({ escalation: "level-1" }),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      "No escalation contacts configured for level",
      expect.objectContaining({ taskId: "t1", level: "level-1" }),
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("uses the default database and sends with Twilio when given nothing else", async () => {
    const { db } = makeDb({
      tasks: [overdue(["u1"])],
      contacts: {
        u1: [{ name: "Me", number: "+111", escalation: "level-1" }],
      },
    });
    vi.mocked(getDb).mockReturnValue(db);

    await runEscalatePastDue(makeEvent());

    expect(sendWhatsApp).toHaveBeenCalledWith(
      "+111",
      expect.stringContaining('"Ship it" is overdue (was due'),
    );
  });

  it("logs and keeps going when a WhatsApp send throws", async () => {
    const send = vi.fn(async (_to: string, _body: string) => {
      throw new Error("twilio down");
    });
    const { db, docs } = makeDb({
      tasks: [overdue(["u1"], { title: "Broken" })],
      contacts: {
        u1: [{ name: "Me", number: "+111", escalation: "level-1" }],
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(logger.error).toHaveBeenCalledWith(
      "Failed to send WhatsApp escalation",
      expect.objectContaining({ error: "twilio down" }),
    );
    // The task is still bumped even when the message fails.
    expect(docs.get("t1")!.ref.update).toHaveBeenCalledWith(
      expect.objectContaining({ escalation: "level-1" }),
    );
  });

  it("stringifies non-Error rejections in the failure log", async () => {
    const send = vi.fn(async (_to: string, _body: string) => {
      // eslint-disable-next-line @typescript-eslint/no-throw-literal
      throw "boom" as unknown as Error;
    });
    const { db } = makeDb({
      tasks: [overdue(["u1"], { title: "Broken" })],
      contacts: {
        u1: [{ name: "Me", number: "+111", escalation: "level-1" }],
      },
    });

    await runEscalatePastDue(makeEvent(), { db, sendWhatsApp: send });

    expect(logger.error).toHaveBeenCalledWith(
      "Failed to send WhatsApp escalation",
      expect.objectContaining({ error: "boom" }),
    );
  });

  it("exposes escalatePastDue as a scheduled function that delegates to runEscalatePastDue", async () => {
    const send = sender();
    const { db } = makeDb({ tasks: [] });
    // The mocked onSchedule just returns the handler, so calling
    // escalatePastDue hits the same code path as runEscalatePastDue.
    await expect(
      (
        escalatePastDue as unknown as (
          event: ScheduledEvent,
          deps: { db: Firestore; sendWhatsApp: typeof send },
        ) => Promise<void>
      )(makeEvent(), { db, sendWhatsApp: send }),
    ).resolves.toBeUndefined();
  });
});

describe("escalatePastDue export", () => {
  it("is defined", () => {
    expect(escalatePastDue).toBeDefined();
  });
});
