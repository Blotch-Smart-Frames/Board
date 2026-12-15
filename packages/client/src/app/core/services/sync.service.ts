import { Service, inject } from '@angular/core';
import {
  deleteField,
  doc,
  getDoc,
  setDoc,
  writeBatch,
  Timestamp,
  type DocumentReference,
} from 'firebase/firestore';
import { FIRESTORE_DB } from '../firebase/firebase.config';
import { CalendarService } from './calendar.service';
import { BoardService } from './board.service';
import { calendarSyncPath, type Task } from '../../shared/types/board';
import type { SyncResult } from '../../shared/types/calendar';

/** What a calendar sync keeps between runs. */
const CHECKPOINT_FIELDS = ['calendarSyncToken', 'lastSyncAt'] as const;

@Service()
export class SyncService {
  private readonly db = inject(FIRESTORE_DB);
  private readonly calendarService = inject(CalendarService);
  private readonly boardService = inject(BoardService);
  private syncInProgress = false;

  async syncTaskToCalendar(boardId: string, task: Task): Promise<string | null> {
    if (!task.calendarSyncEnabled || !task.dueDate) return null;

    const dueDate = task.dueDate.toDate();

    try {
      if (task.calendarEventId) {
        await this.calendarService.updateEvent(task.calendarEventId, {
          summary: task.title,
          description: task.description,
          startDateTime: dueDate,
        });
        return task.calendarEventId;
      }

      const event = await this.calendarService.createEvent({
        summary: task.title,
        description: task.description,
        startDateTime: dueDate,
      });
      await this.boardService.updateTask(boardId, task.id, { calendarEventId: event.id });
      return event.id;
    } catch (error) {
      console.error('Failed to sync task to calendar:', error);
      throw error;
    }
  }

  async unlinkTaskFromCalendar(boardId: string, task: Task): Promise<void> {
    if (task.calendarEventId) {
      try {
        await this.calendarService.deleteEvent(task.calendarEventId);
      } catch (error) {
        console.error('Failed to delete calendar event:', error);
      }
    }
    await this.boardService.updateTask(boardId, task.id, {
      calendarEventId: null,
      calendarSyncEnabled: false,
    });
  }

  async syncCalendarToTasks(boardId: string, tasks: Task[], userId: string): Promise<SyncResult> {
    const result: SyncResult = { created: [], updated: [], deleted: [], errors: [] };
    if (this.syncInProgress) return result;

    this.syncInProgress = true;
    try {
      const checkpointRef = doc(this.db, calendarSyncPath(userId));
      const syncToken = await this.loadSyncToken(userId, checkpointRef);

      const { items, nextSyncToken } = await this.calendarService.syncEvents(syncToken);

      for (const event of items) {
        const task = tasks.find((t) => t.calendarEventId === event.id);
        if (!task) continue;

        try {
          if (event.status === 'cancelled') {
            await this.boardService.updateTask(boardId, task.id, {
              calendarEventId: null,
              calendarSyncEnabled: false,
            });
            result.deleted.push(task.id);
          } else {
            const dueDateTime = event.start.dateTime ?? event.start.date;
            await this.boardService.updateTask(boardId, task.id, {
              title: event.summary,
              description: event.description,
              dueDate: dueDateTime ? new Date(dueDateTime) : undefined,
            });
            result.updated.push(task.id);
          }
        } catch (error) {
          result.errors.push({
            taskId: task.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      if (nextSyncToken) {
        await setDoc(checkpointRef, {
          calendarSyncToken: nextSyncToken,
          lastSyncAt: Timestamp.now(),
        });
      }
    } catch (error) {
      console.error('Failed to sync calendar to tasks:', error);
    } finally {
      this.syncInProgress = false;
    }

    return result;
  }

  /**
   * Where the person's last sync left off, kept in a document only they can read. When that
   * doesn't exist, their profile may hold it instead, where everyone signed in can read it, so
   * it's moved across and taken off the profile in one batch.
   */
  private async loadSyncToken(
    userId: string,
    checkpointRef: DocumentReference,
  ): Promise<string | undefined> {
    const checkpoint = await getDoc(checkpointRef);
    if (checkpoint.exists()) return checkpoint.data()['calendarSyncToken'] as string | undefined;

    const profileRef = doc(this.db, 'users', userId);
    const profile = (await getDoc(profileRef)).data() ?? {};
    const held = CHECKPOINT_FIELDS.filter((field) => field in profile);
    if (held.length === 0) return undefined;

    const batch = writeBatch(this.db);
    batch.set(checkpointRef, Object.fromEntries(held.map((field) => [field, profile[field]])));
    batch.update(profileRef, Object.fromEntries(held.map((field) => [field, deleteField()])));
    await batch.commit();
    return profile['calendarSyncToken'] as string | undefined;
  }

  async enableCalendarSync(boardId: string, task: Task): Promise<string | null> {
    if (!task.dueDate) {
      throw new Error('Task must have a due date to enable calendar sync.');
    }
    await this.boardService.updateTask(boardId, task.id, { calendarSyncEnabled: true });
    return this.syncTaskToCalendar(boardId, { ...task, calendarSyncEnabled: true });
  }

  async disableCalendarSync(boardId: string, task: Task): Promise<void> {
    await this.unlinkTaskFromCalendar(boardId, task);
  }
}
