import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, setDoc, updateDoc } from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  listAll,
  ref,
  updateMetadata,
  uploadBytes,
  uploadBytesResumable,
  type FirebaseStorage,
} from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const rules = readFileSync(
  fileURLToPath(new URL('../../../storage.rules', import.meta.url)),
  'utf8',
);

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-board', storage: { rules } });
});

afterAll(async () => {
  await env.cleanup();
});

const MB = 1024 * 1024;

// A board of each test's own, so no test meets the files another left behind.
let boardId: string;

beforeEach(async () => {
  boardId = randomUUID();
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'boards', boardId), {
      title: 'Trade show',
      ownerId: 'owner',
      collaborators: ['collaborator'],
      orgId: 'acme',
      visibility: 'private',
      createdAt: new Date(0),
      updatedAt: new Date(0),
    });
    await setDoc(doc(context.firestore(), 'organizations', 'acme', 'members', 'teammate'), {
      uid: 'teammate',
      role: 'member',
    });
  });
});

/** Opens the board to everyone in its organization. */
const openToOrganization = () =>
  env.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), 'boards', boardId), { visibility: 'organization' });
  });

function storage(uid: string | null): FirebaseStorage {
  return (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).storage();
}

const at = (uid: string | null, path: string) => ref(storage(uid), path);

// A file as the browser hands it to the app. The Storage SDK uploads it with its type.
const file = (name: string, type: string, size = 16) =>
  new File([new Uint8Array(size)], name, { type });

const picture = (size?: number) => file('beach.png', 'image/png', size);

// Puts a file in place without the rules, as files the app made earlier are.
async function seed(path: string): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    await uploadBytes(ref(context.storage(), path), picture());
  });
}

const background = (name = 'background.png') => `boards/${boardId}/${name}`;

// As StorageService.uploadBoardBackground names and uploads it.
function uploadBackground(uid: string | null, upload: File, path?: string) {
  return uploadBytes(
    at(uid, path ?? background(`background.${upload.type.split('/')[1]}`)),
    upload,
  );
}

// As StorageService.uploadTaskAttachment names it.
const attachment = (fileName = 'floor-plan.png', taskId = 'task-1') =>
  `boards/${boardId}/tasks/${taskId}/attachments/${randomUUID()}.${fileName.split('.').pop()}`;

// As StorageService.uploadTaskAttachment uploads it.
function attach(uid: string | null, path: string, upload: File = picture()) {
  return uploadBytesResumable(at(uid, path), upload).then(() => undefined);
}

describe('board backgrounds', () => {
  it("lets the owner and collaborators put up a JPEG, PNG or WebP picture, and replace each other's", async () => {
    for (const uid of ['owner', 'collaborator']) {
      for (const [name, type] of [
        ['beach.jpg', 'image/jpeg'],
        ['beach.png', 'image/png'],
        ['beach.webp', 'image/webp'],
      ] as const) {
        await assertSucceeds(uploadBackground(uid, file(name, type)));
        await assertSucceeds(
          getDownloadURL(at(uid, background(`background.${type.split('/')[1]}`))),
        );
      }
    }
  });

  it('takes a picture as large as the app does, and refuses one over 10 MB', async () => {
    await assertSucceeds(uploadBackground('owner', picture(5 * MB)));
    await assertFails(uploadBackground('owner', picture(10 * MB + 1)));
  });

  it('refuses a background that is not a JPEG, PNG or WebP picture', async () => {
    await assertFails(uploadBackground('owner', file('party.gif', 'image/gif')));
    await assertFails(uploadBackground('owner', file('logo.svg', 'image/svg+xml')));
    await assertFails(uploadBackground('owner', file('page.html', 'text/html')));
    await assertFails(uploadBackground('owner', file('notes.txt', 'text/plain'), background()));
    await assertSucceeds(uploadBackground('owner', picture(), background()));
  });

  it('refuses a background named for a type other than its own', async () => {
    await assertFails(uploadBackground('owner', picture(), background('background.jpeg')));
    // The app names a JPEG background.jpeg, never background.jpg.
    await assertFails(
      uploadBackground('owner', file('beach.jpg', 'image/jpeg'), background('background.jpg')),
    );
    await assertSucceeds(
      uploadBackground('owner', file('beach.jpg', 'image/jpeg'), background('background.jpeg')),
    );
  });

  it("refuses changing a background's details without uploading a picture", async () => {
    await assertSucceeds(uploadBackground('owner', picture()));
    for (const uid of ['owner', 'collaborator']) {
      await assertFails(updateMetadata(at(uid, background()), { contentType: 'text/html' }));
      await assertFails(updateMetadata(at(uid, background()), { cacheControl: 'no-store' }));
    }
    await assertSucceeds(uploadBackground('collaborator', picture()));
  });

  it('lets a collaborator take the background down, under each name the app tries', async () => {
    for (const name of ['background.jpg', 'background.jpeg', 'background.png', 'background.webp']) {
      await seed(background(name));
      await assertSucceeds(deleteObject(at('collaborator', background(name))));
    }
  });

  it("refuses someone the board isn't shared with, or no one signed in", async () => {
    await seed(background());
    for (const uid of ['stranger', null]) {
      await assertFails(uploadBackground(uid, picture()));
      await assertFails(getDownloadURL(at(uid, background())));
      await assertFails(deleteObject(at(uid, background())));
    }
    await assertSucceeds(uploadBackground('owner', picture()));
    await assertSucceeds(getDownloadURL(at('owner', background())));
    await assertSucceeds(deleteObject(at('owner', background())));
  });
});

describe('task attachments', () => {
  it('lets the owner and collaborators attach pictures and videos, and read where they are', async () => {
    for (const uid of ['owner', 'collaborator']) {
      for (const [name, type] of [
        ['floor-plan.jpg', 'image/jpeg'],
        ['floor-plan.png', 'image/png'],
        ['floor-plan.webp', 'image/webp'],
        ['walkthrough.mp4', 'video/mp4'],
        ['walkthrough.mov', 'video/quicktime'],
        ['walkthrough.webm', 'video/webm'],
      ] as const) {
        const path = attachment(name);
        await assertSucceeds(attach(uid, path, file(name, type)));
        await assertSucceeds(getDownloadURL(at(uid, path)));
      }
    }
  });

  it("keeps a private board's files from the rest of its organization", async () => {
    const path = attachment();
    await seed(path);
    await assertFails(getDownloadURL(at('teammate', path)));
    await assertFails(attach('teammate', attachment()));
  });

  it('lets everyone in the organization attach files to an open board, and no one else', async () => {
    await openToOrganization();
    const path = attachment();
    await assertSucceeds(attach('teammate', path));
    await assertSucceeds(getDownloadURL(at('teammate', path)));
    await assertFails(getDownloadURL(at('stranger', path)));
    await assertFails(attach('stranger', attachment()));
  });

  it('takes a file as large as the app does, and refuses one over 50 MB', async () => {
    await assertSucceeds(attach('owner', attachment(), picture(25 * MB)));
    await assertFails(attach('owner', attachment(), picture(50 * MB + 1)));
  });

  it('refuses a file that is neither a picture nor a video', async () => {
    for (const [name, type] of [
      ['minutes.txt', 'text/plain'],
      ['minutes.pdf', 'application/pdf'],
      ['page.html', 'text/html'],
      ['logo.svg', 'image/svg+xml'],
      ['party.gif', 'image/gif'],
    ] as const) {
      await assertFails(attach('owner', attachment(name), file(name, type)));
    }
    await assertSucceeds(attach('owner', attachment()));
  });

  it('refuses a name the app never gives an attachment', async () => {
    const folder = `boards/${boardId}/tasks/task-1/attachments`;
    await assertFails(attach('owner', `${folder}/floor-plan.png`));
    await assertFails(attach('owner', `${folder}/${randomUUID()}`));
    await assertFails(attach('owner', `${folder}/${randomUUID().toUpperCase()}.png`));
    await assertSucceeds(attach('owner', `${folder}/${randomUUID()}.png`));
    // A file with no extension is named for the whole of its name.
    await assertSucceeds(attach('owner', attachment('Floor plan')));
  });

  it('never lets anyone replace an attachment or change its details', async () => {
    const path = attachment();
    await assertSucceeds(attach('owner', path));
    for (const uid of ['owner', 'collaborator']) {
      await assertFails(attach(uid, path));
      await assertFails(updateMetadata(at(uid, path), { contentType: 'text/html' }));
      await assertFails(updateMetadata(at(uid, path), { cacheControl: 'no-store' }));
    }
    await assertSucceeds(getDownloadURL(at('collaborator', path)));
    await assertSucceeds(deleteObject(at('collaborator', path)));
  });

  it('lets any member remove an attachment, whoever uploaded it', async () => {
    const mine = attachment();
    const theirs = attachment();
    await assertSucceeds(attach('owner', mine));
    await assertSucceeds(attach('collaborator', theirs));
    await assertSucceeds(deleteObject(at('collaborator', mine)));
    await assertSucceeds(deleteObject(at('owner', theirs)));
  });

  it("lets members reach the attachments of a task that's moved to another board", async () => {
    // Moving a task deletes its document here, but its attachments stay put.
    const path = attachment('floor-plan.png', 'moved-task');
    await seed(path);
    await assertSucceeds(getDownloadURL(at('collaborator', path)));
    await assertSucceeds(deleteObject(at('collaborator', path)));
  });

  it("refuses someone the board isn't shared with, or no one signed in", async () => {
    const path = attachment();
    await seed(path);
    for (const uid of ['stranger', null]) {
      await assertFails(attach(uid, attachment()));
      await assertFails(getDownloadURL(at(uid, path)));
      await assertFails(deleteObject(at(uid, path)));
    }
    await assertSucceeds(attach('owner', attachment()));
    await assertSucceeds(getDownloadURL(at('owner', path)));
    await assertSucceeds(deleteObject(at('owner', path)));
  });
});

describe('anything else', () => {
  it('refuses a file anywhere the app never puts one', async () => {
    for (const path of [
      `boards/${boardId}/beach.png`,
      `boards/${boardId}/backgrounds/background.png`,
      `boards/${boardId}/background.png/beach.png`,
      `boards/${boardId}/tasks/task-1/${randomUUID()}.png`,
      `boards/${boardId}/tasks/task-1/comments/${randomUUID()}.png`,
      `boards/${boardId}/tasks/task-1/attachments/thumbnails/${randomUUID()}.png`,
      `users/owner/${randomUUID()}.png`,
      `${randomUUID()}.png`,
    ]) {
      await assertFails(uploadBytes(at('owner', path), picture()));
    }
    await assertSucceeds(uploadBackground('owner', picture()));
    await assertSucceeds(attach('owner', attachment()));
  });

  it('refuses reading a file the app never put there', async () => {
    const stray = `boards/${boardId}/beach.png`;
    await seed(stray);
    await seed(background());
    await assertFails(getDownloadURL(at('owner', stray)));
    await assertFails(deleteObject(at('owner', stray)));
    await assertSucceeds(getDownloadURL(at('owner', background())));
  });

  it("refuses listing a board's files, which the app never does", async () => {
    const path = attachment();
    await seed(path);
    await seed(background());
    await assertFails(listAll(at('owner', `boards/${boardId}`)));
    await assertFails(listAll(at('owner', `boards/${boardId}/tasks/task-1/attachments`)));
    await assertSucceeds(getDownloadURL(at('owner', path)));
    await assertSucceeds(getDownloadURL(at('owner', background())));
  });

  it("refuses files for a board that doesn't exist", async () => {
    const missing = randomUUID();
    await assertFails(uploadBytes(at('owner', `boards/${missing}/background.png`), picture()));
    await assertFails(
      attach('owner', `boards/${missing}/tasks/task-1/attachments/${randomUUID()}.png`),
    );
    await assertSucceeds(uploadBackground('owner', picture()));
  });
});
