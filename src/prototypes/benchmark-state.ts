/**
 * @file
 *
 * What the engine benchmark keeps in the renderer between its steps.
 */

/* v8 ignore file -- Not unit tested: benchmark state kept in the renderer between the performance suite's callbacks, which are its test. */

import type { BruteScanEngine } from './brute-scan-engine.ts';
import type {
  IndexedFile,
  TrigramIndexEngine
} from './trigram-index-engine.ts';

/**
 * A step run in the renderer longer than one call may last, polled from Node.
 */
export interface BenchmarkJob {
  /**
   * Why it failed, once it has.
   */
  readonly error?: string;
  /**
   * Whether it has ended, either way.
   */
  readonly isDone: boolean;
  /**
   * What it returned, once it has.
   */
  readonly result?: unknown;
}

/**
 * The benchmark's state across callbacks.
 */
export class BenchmarkState {
  private bruteScan: BruteScanEngine | null = null;
  private readonly coreResults = new Map<string, string[]>();
  private files: IndexedFile[] = [];
  private readonly jobs = new Map<string, BenchmarkJob>();
  private trigramIndex: null | TrigramIndexEngine = null;

  /**
   * Returns the built brute-scan engine.
   *
   * @returns The engine.
   */
  public getBruteScan(): BruteScanEngine {
    if (!this.bruteScan) {
      throw new Error('Brute scan not built');
    }
    return this.bruteScan;
  }

  /**
   * Returns core Search's result paths for a query label.
   *
   * @param label - The query label.
   * @returns The paths, or an empty list before the baseline ran.
   */
  public getCoreResult(label: string): string[] {
    return this.coreResults.get(label) ?? [];
  }

  /**
   * Returns the benchmark's files, in id order.
   *
   * @returns The files.
   */
  public getFiles(): IndexedFile[] {
    return this.files;
  }

  /**
   * Returns how a job started by {@link startJob} stands.
   *
   * @param name - The job's name.
   * @returns Its state.
   */
  public getJob(name: string): BenchmarkJob {
    const job = this.jobs.get(name);
    if (!job) {
      throw new Error(`No job ${name} was started`);
    }
    return job;
  }

  /**
   * Returns the built trigram index.
   *
   * @returns The engine.
   */
  public getTrigramIndex(): TrigramIndexEngine {
    if (!this.trigramIndex) {
      throw new Error('Trigram index not built');
    }
    return this.trigramIndex;
  }

  /**
   * Stores or clears the brute-scan engine.
   *
   * @param engine - The engine, or `null`.
   */
  public setBruteScan(engine: BruteScanEngine | null): void {
    this.bruteScan = engine;
  }

  /**
   * Stores core Search's result paths for a query label.
   *
   * @param label - The query label.
   * @param paths - The paths.
   */
  public setCoreResult(label: string, paths: string[]): void {
    this.coreResults.set(label, paths);
  }

  /**
   * Stores the benchmark's files.
   *
   * @param files - The files, in id order.
   */
  public setFiles(files: IndexedFile[]): void {
    this.files = files;
  }

  /**
   * Stores or clears the trigram index.
   *
   * @param engine - The engine, or `null`.
   */
  public setTrigramIndex(engine: null | TrigramIndexEngine): void {
    this.trigramIndex = engine;
  }

  /**
   * Starts a job and returns at once; {@link getJob} tells when it ends.
   *
   * @param name - The job's name; a job of the same name started before is forgotten.
   * @param run - The work.
   */
  public startJob(name: string, run: () => Promise<unknown>): void {
    this.jobs.set(name, { isDone: false });
    run()
      .then((result: unknown) => {
        this.jobs.set(name, { isDone: true, result });
      })
      .catch((error: unknown) => {
        this.jobs.set(name, { error: error instanceof Error ? error.stack ?? error.message : String(error), isDone: true });
      });
  }
}
