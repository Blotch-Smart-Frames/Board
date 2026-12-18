/**
 * Shared domain models for the board app, consumed by both the Angular client
 * (`firebase/firestore`) and the Firebase Functions (`firebase-admin/firestore`).
 *
 * The two Firestore SDKs ship different `Timestamp` classes, so instead of
 * importing either one we describe the members we actually use via a structural
 * interface. Both SDK `Timestamp` classes structurally satisfy it (they carry
 * these members and more), so a value from either assigns into these fields and
 * `.toDate()` reads compile in both packages.
 */
export interface FirestoreTimestamp {
  readonly seconds: number;
  readonly nanoseconds: number;
  toDate(): Date;
  toMillis(): number;
}

export type Sprint = {
  id: string;
  name: string;
  startDate: FirestoreTimestamp;
  endDate: FirestoreTimestamp;
  order: string;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

export type SprintConfig = {
  durationDays: number;
};

export type CreateSprintInput = {
  name: string;
  startDate: Date;
  endDate: Date;
};

export type UpdateSprintInput = {
  name?: string;
  startDate?: Date;
  endDate?: Date;
};

export type Label = {
  id: string;
  name: string;
  color: string;
  /** Shown before the name. `null` or absent when the label has none. */
  emoji?: string | null;
  order: string;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

export type CreateLabelInput = {
  name: string;
  color: string;
  /** Empty or `null` for a label with no emoji. */
  emoji?: string | null;
};

export type UpdateLabelInput = {
  name?: string;
  color?: string;
  /**
   * `null` takes the emoji off the label; leave it out to keep the current one. Never send
   * `undefined`, which Firestore refuses.
   */
  emoji?: string | null;
};

export type Attachment = {
  id: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  storagePath: string;
  downloadUrl: string;
  uploadedAt: number;
};

/**
 * Who can open a board besides its owner and the people it's shared with:
 * no one else, or everyone in its organization.
 */
export const BOARD_VISIBILITIES = ['private', 'organization'] as const;

export type BoardVisibility = (typeof BOARD_VISIBILITIES)[number];

export type Board = {
  id: string;
  title: string;
  ownerId: string;
  collaborators: string[];
  /**
   * The organization the board belongs to. Boards made before organizations
   * have none until the migration moves them into one.
   */
  orgId?: string;
  /** Missing means `private`, as every new board starts. */
  visibility?: BoardVisibility;
  backgroundImageUrl?: string;
  sprintConfig?: SprintConfig;
  /**
   * IDs of lists that act as archives: dragging a task into one of these marks
   * the task `archive: true`, and dragging it back out clears the flag. Stored
   * as IDs (not titles) so renaming a list keeps the configuration intact.
   */
  archivalListIds?: string[];
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

export type List = {
  id: string;
  title: string;
  order: string;
  createdAt: FirestoreTimestamp;
};

// Title limits, kept by the app's forms and the MCP tools alike, and for a
// task's title by firestore.rules too. Each counts UTF-16 code units, as
// `String.length` and the rules' `size()` both do, so an emoji such as 😀
// counts as two.

/** The longest a task's title can be, so it stays short enough to scan on a card. */
export const MAX_TASK_TITLE_LENGTH = 70;

/** The longest a list's title can be, so it fits the list's header. */
export const MAX_LIST_TITLE_LENGTH = 30;

/**
 * How far a past-due ticket has been escalated. Bumped one step per escalation
 * run by the `escalatePastDue` scheduled function, capped at `level-3`.
 */
export type EscalationLevel = 'none' | 'level-1' | 'level-2' | 'level-3';

/**
 * A WhatsApp contact to notify when a ticket reaches a given escalation level.
 * Configured per user in their {@link EscalationSettings}.
 */
export type EscalationContact = {
  name: string;
  /** Phone number in E.164 form, e.g. `+14155238886`. */
  number: string;
  /** The escalation level whose notification goes to this contact. */
  escalation: EscalationLevel;
};

/**
 * Who to tell as a person's assigned tickets escalate, kept at
 * {@link escalationSettingsPath} rather than on their profile: everyone signed
 * in can read a profile, while only the person can read this, and only the
 * functions write it.
 */
export type EscalationSettings = {
  /** WhatsApp contacts to notify as this user's assigned tickets escalate. */
  contacts: EscalationContact[];
};

/** The document holding a person's {@link EscalationSettings}. */
export function escalationSettingsPath(uid: string): string {
  return `users/${uid}/private/escalation`;
}

/**
 * Where a person's sync from their Google Calendar left off, kept at
 * {@link calendarSyncPath} rather than on their profile, which everyone signed
 * in can read. Only the person reads and writes it.
 */
export type CalendarSyncCheckpoint = {
  /** Google Calendar's sync token, which asks for only the events changed since. */
  calendarSyncToken?: string;
  /** When the sync last finished. */
  lastSyncAt?: FirestoreTimestamp;
};

/** The document holding a person's {@link CalendarSyncCheckpoint}. */
export function calendarSyncPath(uid: string): string {
  return `users/${uid}/private/calendarSync`;
}

export type Task = {
  id: string;
  listId: string;
  title: string;
  description?: string;
  order: string;
  startDate?: FirestoreTimestamp;
  dueDate?: FirestoreTimestamp;
  calendarEventId?: string;
  calendarSyncEnabled: boolean;
  /**
   * Whether the task has been archived. Set to `true` when a task is dragged
   * into one of the board's archival lists (see {@link Board.archivalListIds});
   * absent or `false` means active. The board view filters archived tasks out at
   * the Firestore query level to keep document reads bounded on large boards.
   * (Every task written by the app carries this field — see BoardService.addTask
   * and the one-off backfill — so `where('archive','==',false)` matches them.)
   */
  archive: boolean;
  /** When the task was last archived. `null` on tasks that are not currently archived. */
  archivedAt: FirestoreTimestamp | null;
  createdBy: string;
  assignedTo?: string[];
  labelIds?: string[];
  color?: string;
  attachments?: Attachment[];
  commentCount?: number;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
  /**
   * Current escalation level for a past-due ticket. Absent means `none`. Only
   * the `escalatePastDue` function writes it; the rules refuse it from clients.
   */
  escalation?: EscalationLevel;
};

export type User = {
  id: string;
  email: string;
  displayName: string;
  photoURL?: string;
};

/**
 * Resolved collaborator view for a board: merges the users collection with
 * owner/self fallbacks so an unsynced owner or unknown user still renders.
 */
export type Collaborator = {
  id: string;
  email: string;
  name: string;
  photoURL?: string | null;
  isOwner: boolean;
  /**
   * Outside the board's organization: shared the board on its own, and marked
   * as such wherever people are listed or picked.
   */
  isExternal?: boolean;
};

export type CreateTaskInput = {
  title: string;
  description?: string;
  startDate?: Date;
  dueDate?: Date;
  calendarSyncEnabled?: boolean;
  archive?: boolean;
  assignedTo?: string[];
  labelIds?: string[];
  color?: string;
  attachments?: Attachment[];
};

export type UpdateTaskInput = {
  title?: string;
  description?: string;
  startDate?: Date | null;
  dueDate?: Date | null;
  calendarEventId?: string | null;
  calendarSyncEnabled?: boolean;
  archive?: boolean;
  assignedTo?: string[];
  labelIds?: string[];
  color?: string | null;
  attachments?: Attachment[];
};

export type CreateListInput = {
  title: string;
};

export type UpdateListInput = {
  title?: string;
};

export type Comment = {
  id: string;
  text: string;
  authorId: string;
  createdAt: FirestoreTimestamp;
  updatedAt: FirestoreTimestamp;
};

export type CreateCommentInput = {
  text: string;
};

export type UpdateCommentInput = {
  text: string;
};

export type HistoryAction =
  | 'label_added'
  | 'label_removed'
  | 'assignee_added'
  | 'assignee_removed'
  | 'attachment_added'
  | 'attachment_removed'
  | 'moved'
  | 'board_migrated'
  | 'archived'
  | 'unarchived'
  | 'field_changed';

export type HistoryEntry = {
  id: string;
  action: HistoryAction;
  field?: string;
  userId: string;
  metadata?: {
    labelName?: string;
    labelColor?: string;
    userName?: string;
    fromListName?: string;
    toListName?: string;
    fromBoardName?: string;
    toBoardName?: string;
    fileName?: string;
    oldValue?: string;
    newValue?: string;
  };
  createdAt: FirestoreTimestamp;
};

export type CreateBoardInput = {
  title: string;
};

export type FindUserByEmailInput = {
  email: string;
};

/**
 * Who signed in to Board with an address, as the `findUserByEmail` callable
 * answers when someone shares a board or invites a person to an office: their
 * id alone, or `null` when no one has. Their name and photo are on their
 * profile, which anyone signed in can read by id.
 */
export type FindUserByEmailResult = { id: string } | null;

/**
 * A pending "connect an AI assistant" request, as shown on the consent screen.
 * Created when an MCP client (ChatGPT, Claude, …) starts the OAuth flow; the
 * signed-in user then approves or denies it via the `decideMcpConnectRequest`
 * callable.
 */
export type McpConnectRequestInfo = {
  /** Self-reported name of the app asking for access. */
  clientName: string;
  /** The app's homepage, when it published one. */
  clientUri: string | null;
  /** Hostname the browser is sent back to once the user decides. */
  redirectHost: string;
  /**
   * True when that redirect points at the user's own machine (a loopback
   * address), e.g. a CLI such as Claude Code. Anything on the machine could be
   * listening there, so the consent screen should warn about it.
   */
  isLoopbackRedirect: boolean;
  /** When the request expires, in epoch milliseconds. */
  expiresAt: number;
};

export type GetMcpConnectRequestInput = {
  requestId: string;
};

export type DecideMcpConnectRequestInput = {
  requestId: string;
  approve: boolean;
};

export type DecideMcpConnectRequestResult = {
  /** Where to send the browser next: the MCP client's redirect URI with a code or an error. */
  redirectUrl: string;
};

export * from './organizations';
export * from './rooms';
export * from './zoned-time';
