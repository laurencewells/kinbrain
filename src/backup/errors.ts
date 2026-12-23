/** A failure retrying cannot fix: the job runner fails the job instead of retrying. */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
