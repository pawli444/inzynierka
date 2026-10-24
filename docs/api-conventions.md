# API conventions

## Paths and responses

- Public routes use `/api/v1/...`.
- Successful collection responses use `{ "data": [], "meta": { "page", "limit", "total", "totalPages" } }`.
- Error responses use the following shape:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid input",
    "details": [{ "field": "email", "issue": "Invalid format" }],
    "correlationId": "uuid-v4"
  }
}
```

- A `correlationId` is accepted from or generated for the `X-Correlation-Id` header and is returned
  in responses.
- `GET /health` reports process liveness. `GET /health/ready` reports required dependency health.
- `/internal/*` routes are service-to-service only and must not be routed by the API gateway.

## Error status mapping

| Error                  | HTTP status | Code                  |
| ---------------------- | ----------: | --------------------- |
| Validation             |         400 | `VALIDATION_ERROR`    |
| Unauthenticated        |         401 | `UNAUTHORIZED`        |
| Forbidden              |         403 | `FORBIDDEN`           |
| Missing resource       |         404 | `NOT_FOUND`           |
| Conflict               |         409 | `CONFLICT`            |
| Rate limited           |         429 | `RATE_LIMITED`        |
| Dependency unavailable |         503 | `SERVICE_UNAVAILABLE` |
| Unexpected error       |         500 | `INTERNAL_ERROR`      |

Error details and stack traces are not exposed in production responses unless they are explicitly
part of a validation error.
