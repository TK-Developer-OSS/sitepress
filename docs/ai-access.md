# AI access (MCP)

> **Development version.** The endpoint, tools and rules can still change.

sitepress has a [Model Context Protocol](https://modelcontextprotocol.io) endpoint. AI tools such as Claude Code can use it to read and edit the site without the admin screens. Every save goes through the same data layer as the admin, so sanitizing, validation and revisions apply. Nothing touches the database directly.

Everything here is set up under **AI Access** in the admin.

## The endpoint

```
POST https://<your site>/<admin_path>/mcp
Authorization: Bearer <API key>
```

- It uses MCP's Streamable HTTP transport in stateless JSON mode. Each POST gets one JSON answer, so it runs on plain PHP hosting.
- The supported protocol versions are 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05.
- `GET` returns 405, and a request with only notifications returns 202.
- A request with an `Origin` header from another site is refused.
- The URL contains the admin path, so keep it private. Use HTTPS only.

## API keys

- Create a key on **AI Access**. It is shown once and never again, because the database keeps only its SHA-256 hash.
- A key acts as the user who created it, and revisions it saves are recorded under that user.
- Make one key per tool or computer, so you can revoke them separately. The key list shows when and from where each key was last used.
- After 5 failed attempts from one IP address within 15 minutes, that address is blocked for 15 minutes (HTTP 429).

## Rules

The rules apply to every key and to one-time connections:

| Rule | Default | Effect |
|---|---|---|
| Allow AI access | on | When it is off, every request is refused (403), even with a valid key. |
| Allow publishing | on | When it is off, new records are saved as drafts. Changes to published records become unpublished draft revisions that a person publishes in the admin. |
| Allow moving records to the Trash | off | Records are never deleted permanently through the endpoint. |
| Allow adding and editing categories | on | |
| Allow image uploads | on | The same checks as Media. |
| Allow changing the structure | off | Creating directories, lists and scalars, and adding or changing fields. |

A tool that the rules do not allow is left out of `tools/list` and refused if it is called.

## Tools

| Tool | Needs rule | What it does |
|---|---|---|
| `get_site_structure` | | Lists the virtual databases, lists, fields, record counts and the current rules. Call it first. |
| `get_list` | | Shows one list or scalar with its fields and categories. |
| `find_records` | | Searches a list by keyword, category, field conditions, order and paging. |
| `get_record` | | Reads one record with its body, fields and categories. It also returns any unpublished draft revision. |
| `save_record` | | Creates or updates a record. Only the values you pass change. Results include the public URL. |
| `trash_records` | Trash | Moves records to the Trash. |
| `save_category` | Categories | Adds or changes a category. |
| `create_node` | Structure | Creates a directory, list or scalar. |
| `save_field` | Structure | Adds or changes a field. |
| `upload_image` | Uploads | Uploads an image sent as base64. |
| `list_images` | | Lists uploaded images. |

## Connecting Claude Code

Claude Code connects from your own computer. This works the same in the terminal and in the IDE extensions.

```sh
claude mcp add --transport http sitepress https://<your site>/<admin_path>/mcp \
  --header "Authorization: Bearer <API key>"
```

## Connecting Claude on GitHub

Claude in GitHub Actions and Claude Code on the web read `.mcp.json` from the repository:

```json
{
  "mcpServers": {
    "sitepress": {
      "type": "http",
      "url": "${SITEPRESS_MCP_URL}",
      "headers": { "Authorization": "Bearer ${SITEPRESS_MCP_KEY}" }
    }
  }
}
```

Keep both values in the repository's secrets, and never write the URL or the key in the repository. Use a separate key for GitHub, so you can revoke it on its own.

## One-time connections for claude.ai

claude.ai connectors cannot send a fixed key; they sign in with OAuth. sitepress does not keep a permanent OAuth sign-in endpoint, because an endpoint at a well-known place is a constant target. Instead:

1. On **AI Access**, a signed-in user clicks **Issue Connection**. sitepress shows a server URL, an OAuth client ID and a client secret, once. The URL has the form `https://<your site>/<admin_path>/mcp/c/<32 random hex digits>`, with a new address for each connection.
2. In claude.ai, add a custom connector with the server URL. Open **Advanced settings** and enter the client ID and the secret.
3. When claude.ai asks you to connect, the approval screen opens inside the admin. You sign in to the admin if you are not signed in already. Only the user who issued the connection can approve it.

How the connection is protected:

- **It closes after one hour.** Everything at that address closes, and the address then answers like any other missing admin page. Unknown and closed addresses look the same, so probing them reveals nothing. You can also close a connection earlier.
- **The token is single-use.** The access token is handed out once and expires with the connection. There is no refresh token; for the next session, issue a new connection.
- **The flow is locked down.**
  - PKCE (S256) is required.
  - The authorization code works once, for 2 minutes.
  - Codes go only to claude.ai's own callback URLs.
  - There is no dynamic client registration.
  - The database keeps only hashes of the secret, the code and the token.
- **Sessions belong to the address.** MCP sessions (`Mcp-Session-Id`) are tied to that address and end with it.

Requests from claude.ai come from Anthropic's servers, not from your browser. Only the approval screen is opened in your browser.

Next: [Testing](testing.md).
