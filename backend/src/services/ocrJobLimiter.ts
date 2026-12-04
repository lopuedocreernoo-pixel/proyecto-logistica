export class OcrCapacityError extends Error {
  constructor() {
    super("La capacidad de validación OCR está completa. Intentá nuevamente.");
    this.name = "OcrCapacityError";
  }
}

export class OcrJobLimiter {
  private activeJobs = 0;
  private readonly waiters: Array<(release: () => void) => void> = [];

  constructor(
    private readonly maxConcurrentJobs: number,
    private readonly maxQueuedJobs: number,
  ) {
    if (
      !Number.isInteger(maxConcurrentJobs) ||
      maxConcurrentJobs < 1 ||
      !Number.isInteger(maxQueuedJobs) ||
      maxQueuedJobs < 0
    ) {
      throw new Error("Los límites de trabajos OCR deben ser enteros válidos.");
    }
  }

  acquire(): Promise<() => void> {
    if (this.activeJobs < this.maxConcurrentJobs) {
      this.activeJobs += 1;
      return Promise.resolve(this.createRelease());
    }
    if (this.waiters.length >= this.maxQueuedJobs) {
      return Promise.reject(new OcrCapacityError());
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  private createRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) {
        next(this.createRelease());
      } else {
        this.activeJobs -= 1;
      }
    };
  }
}
