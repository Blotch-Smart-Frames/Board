/**
 * Sprints written straight to the emulator, in the shape the app writes them.
 */
import { randomUUID } from "node:crypto";

import { type Sprint } from "@blotch/model";
import { type APIRequestContext } from "@playwright/test";
import { generateNKeysBetween } from "fractional-indexing";

import { seedDocuments } from "../emulator/firestore";
import { type SeedData } from "../emulator/firestore-value";

export type SprintSeed = {
  readonly name: string;
  readonly startDate: Date;
  readonly endDate: Date;
};

/**
 * Writes sprints to a board, in the order given, and resolves to their ids in the same order.
 */
export async function seedSprints(
  request: APIRequestContext,
  boardId: string,
  sprints: readonly SprintSeed[],
): Promise<string[]> {
  const now = new Date();
  const orders = generateNKeysBetween(null, null, sprints.length);
  const ids = sprints.map(() => randomUUID().replaceAll("-", "").slice(0, 20));
  const documents: Record<string, Record<string, unknown>> = {};
  sprints.forEach((sprint, index) => {
    const data: SeedData<Omit<Sprint, "id">> = {
      ...sprint,
      order: orders[index] as string,
      createdAt: now,
      updatedAt: now,
    };
    documents[`boards/${boardId}/sprints/${ids[index]}`] = data;
  });
  await seedDocuments(request, documents);
  return ids;
}
