import type { Content, Part } from '@m31a/genai';
import { estimateTokenCountFloatSync } from '../utils/tokenCalculation.js';

/**
 * A durable wrapper for M31A Content that carries a stable ID.
 * This ID is preserved across all transformations and is used as the anchor
 * for context graph node identity.
 */
export interface HistoryTurn {
  readonly id: string;
  readonly content: Content;
}

interface TurnTokenEntry {
  readonly contentRef: Content;
  readonly partsRef: Part[] | undefined;
  readonly partsLen: number;
  readonly tokensFloat: number;
}

/**
 * The 'Strong Owner' of chat history turns.
 * It ensures that every turn in the session is associated with a durable ID.
 */
export class AgentChatHistory {
  private history: HistoryTurn[] = [];
  private version = 0;
  private tokenEntries: Array<TurnTokenEntry | undefined> = [];
  private cachedTotalFloat: number | undefined = undefined;

  constructor(initialTurns: HistoryTurn[] = []) {
    this.history = [...initialTurns];
  }

  getVersion(): number {
    return this.version;
  }

  invalidateCache(): void {
    this.version++;
    this.tokenEntries = [];
    this.cachedTotalFloat = undefined;
  }

  /**
   * Returns an estimated token count across all turns, caching per-turn
   * token estimates so unchanged historical turns are not re-scanned.
   */
  getEstimatedTokenCount(): number {
    if (this.cachedTotalFloat !== undefined) {
      return Math.floor(this.cachedTotalFloat);
    }

    let totalFloat = 0;
    const nextEntries = new Array<TurnTokenEntry | undefined>(
      this.history.length,
    );
    for (let i = 0; i < this.history.length; i++) {
      const turn = this.history[i];
      const parts = turn.content.parts;
      const partsLen = parts?.length ?? 0;
      const existing = this.tokenEntries[i];
      if (
        existing &&
        existing.contentRef === turn.content &&
        existing.partsRef === parts &&
        existing.partsLen === partsLen
      ) {
        nextEntries[i] = existing;
        totalFloat += existing.tokensFloat;
      } else {
        const tokensFloat = parts ? estimateTokenCountFloatSync(parts) : 0;
        nextEntries[i] = {
          contentRef: turn.content,
          partsRef: parts,
          partsLen,
          tokensFloat,
        };
        totalFloat += tokensFloat;
      }
    }
    this.tokenEntries = nextEntries;
    this.cachedTotalFloat = totalFloat;
    return Math.floor(totalFloat);
  }

  /**
   * Adds a new turn to the history.
   * Every turn must have a durable ID, usually provided by the ChatRecordingService.
   */
  push(turn: HistoryTurn) {
    this.history.push(turn);
    this.version++;
    if (this.cachedTotalFloat !== undefined) {
      const parts = turn.content.parts;
      const tokensFloat = parts ? estimateTokenCountFloatSync(parts) : 0;
      this.tokenEntries.push({
        contentRef: turn.content,
        partsRef: parts,
        partsLen: parts?.length ?? 0,
        tokensFloat,
      });
      this.cachedTotalFloat += tokensFloat;
    }
  }

  /**
   * Overwrites the entire history with a new list of turns.
   */
  set(turns: readonly HistoryTurn[]) {
    // Preserve cached token entries by Content reference for unchanged turns
    let preservedByContent: Map<Content, TurnTokenEntry> | undefined;
    if (this.tokenEntries.length > 0) {
      preservedByContent = new Map();
      for (const entry of this.tokenEntries) {
        if (entry) {
          preservedByContent.set(entry.contentRef, entry);
        }
      }
    }

    this.history = [...turns];
    this.version++;
    this.cachedTotalFloat = undefined;
    if (preservedByContent) {
      this.tokenEntries = this.history.map((turn) => {
        const entry = preservedByContent.get(turn.content);
        if (
          entry &&
          entry.partsRef === turn.content.parts &&
          entry.partsLen === (turn.content.parts?.length ?? 0)
        ) {
          return entry;
        }
        return undefined;
      });
    } else {
      this.tokenEntries = [];
    }
  }

  clear() {
    this.history = [];
    this.version++;
    this.tokenEntries = [];
    this.cachedTotalFloat = 0;
  }

  /**
   * Rolls back the history to a specified length.
   * Useful when a stream fails and we need to remove the un-responded turn(s).
   */
  rollback(length: number) {
    if (length >= 0 && length <= this.history.length) {
      this.history = this.history.slice(0, length);
      this.version++;
      if (this.tokenEntries.length > length) {
        this.tokenEntries.length = length;
      }
      this.cachedTotalFloat = undefined;
    }
  }

  get(): readonly HistoryTurn[] {
    return this.history;
  }

  /**
   * Returns a copy of the raw M31A Content[] for API consumption.
   */
  getContents(): Content[] {
    return this.history.map((h) => h.content);
  }

  map<U>(
    callback: (value: HistoryTurn, index: number, array: HistoryTurn[]) => U,
  ): U[] {
    return this.history.map(callback);
  }

  flatMap<U>(
    callback: (
      value: HistoryTurn,
      index: number,
      array: HistoryTurn[],
    ) => U | readonly U[],
  ): U[] {
    return this.history.flatMap(callback);
  }

  get length(): number {
    return this.history.length;
  }
}
