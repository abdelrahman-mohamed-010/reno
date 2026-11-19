// Plain-text search over a few fields.

export const contains = (search: string, fields: (string | undefined)[]) => fields.some((field) => field?.toLowerCase().includes(search));
