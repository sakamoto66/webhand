/** The session state's type, in a leaf module: engines/ fill it in and session.ts keeps it. */

// biome-ignore lint/suspicious/noExplicitAny: the session state is a JSON document shared by every command.
export type State = Record<string, any>;
