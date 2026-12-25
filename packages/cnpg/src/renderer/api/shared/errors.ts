export function reasonOf(error: unknown): string {
  // Freelens throws the Kubernetes Status object directly for a forbidden GET.
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }

  return String(error);
}
