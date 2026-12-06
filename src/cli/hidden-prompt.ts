import * as readline from 'node:readline';
import { Writable } from 'node:stream';

/**
 * Prompts the user for a secret without echoing characters to the terminal.
 */
export async function promptHidden(promptText: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new Error('Hidden password prompt requires an interactive TTY.');
  }

  let muted = false;
  const mutableStdout = new Writable({
    write(chunk: Buffer | string, encoding: BufferEncoding, callback) {
      if (!muted) {
        process.stdout.write(chunk, encoding);
      }
      callback();
    },
  });

  const rl = readline.createInterface({
    input: process.stdin,
    output: mutableStdout,
    terminal: true,
  });

  return new Promise<string>((resolve) => {
    process.stdout.write(promptText);
    muted = true;
    rl.question('', (answer) => {
      muted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(answer);
    });
  });
}

export async function promptConfirmedPassword(
  label: string,
  minLength: number,
): Promise<string> {
  const password = await promptHidden(
    `${label} (min ${minLength} characters): `,
  );
  if (password.length < minLength) {
    throw new Error(`Password must be at least ${minLength} characters long.`);
  }

  const confirm = await promptHidden('Confirm password: ');
  if (password !== confirm) {
    throw new Error('Passwords do not match.');
  }

  return password;
}
