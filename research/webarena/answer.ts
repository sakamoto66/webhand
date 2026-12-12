/** The FinalAgentResponse a host was asked to end its last message with. */

import { validateAgentResponse } from "./response.ts";

function objectOf(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The response in the host's last message: its last line or fenced block that is an object with task_type. Null when
 * there is none or it is not valid; no response is then written, and the task scores as failed. Fields the response
 * may not hold are dropped, since the host, unlike a command, cannot be asked again.
 */
export function answerOf(said: string) {
  const fenced = [...said.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)].map((match) => match[1]);
  const lines = said.split("\n").map((line) => line.trim().replace(/^`+|`+$/g, ""));
  const found = [...fenced, ...lines].map(objectOf).filter((value) => value && "task_type" in value);
  const value = found.at(-1);
  if (!value) return null;
  const taskType = String(value.task_type);
  const status = String(value.status);
  const retrieves = taskType.trim().toUpperCase() === "RETRIEVE" && status.trim().toUpperCase() === "SUCCESS";
  try {
    return validateAgentResponse({
      taskType,
      status,
      retrievedDataRaw: retrieves ? JSON.stringify(value.retrieved_data ?? null) : null,
      errorDetails: null,
    });
  } catch {
    return null;
  }
}
