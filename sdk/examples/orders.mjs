// Run with Node.js 24. Both providers are simulated, so no API keys are needed.
import assert from "node:assert/strict"
import { createCAM, parseCall } from "@context-attachment-manager/sdk"

// Two 96 × 44 PNGs with the same layout. Only the order total changes.
const draft = "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAsCAAAAAC/aeLzAAAAZklEQVR42u3WQQrAIAxE0bn/pduVUCQ60bSL4s92hFcYg9X18QgA4IeApCEaZXoMQB1QN1E2A8MPAEgDLVwpGeBdILU0ZtEA6oAre3YBUiUD2EXbKdllAHnAHlx4iABqAL/vAAcCN2Cs0uSsy7W0AAAAAElFTkSuQmCC" // $19
const final = "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAsCAAAAAC/aeLzAAAAZElEQVR42u3WsQ4AEAxF0ff/P80kEUGLGsTtJqVnaBpVuhwCAHgQkNRFVYX3DcA6oCZGBdocQAxQLnmaaJ0B9gDPMI3yAHGA1ezjJgOYgzZr8qwYQAzg/fRXlgGAPYD1HeBDIAPntNLkVpauEgAAAABJRU5ErkJggg==" // $91

// The host derives the scope from the signed-in user and the active task.
const cam = createCAM()
const scope = { tenant: "north", project: "orders", session: "order-42" }
const review = cam.session(scope)
const responses = "openai-responses"
const tools = [review.tool(responses)]
const input = [{ role: "user", content: [
  { type: "input_text", text: "Here are the draft and final totals, in that order." },
  ...[draft, final].map(data => ({ type: "input_image", image_url: "data:image/png;base64," + data })),
] }]
const initial = review.prepare(responses, { tools, input })
assert.equal(initial.stats.omitted, 0)
const [first, second] = initial.images
assert.notEqual(first.id, second.id)
review.describe(first.id, "Draft receipt")
review.describe(second.id, "Final receipt")
review.decide(second.id, "Customer approved this version")

// Keep the full history in the host. Only send the prepared body to the provider.
const followUp = review.prepare(responses, { tools, input: [
  ...input,
  { role: "assistant", content: "I have both receipts." },
  { role: "user", content: "Check the final total again." },
] })
assert.equal(followUp.stats.omitted, 2)
const wire = JSON.stringify(followUp.body)
assert.ok(wire.includes(second.id) && !wire.includes(draft) && !wire.includes(final))

// Another agent takes over the same task in this process.
const audit = cam.session({ ...scope })
const messages = "anthropic-messages"
const brief = audit.handoff()
assert.ok(brief.includes(second.id) && !brief.includes(draft) && !brief.includes(final))

// Send the brief and tool declaration to the new model. Simulate its reply here.
const receipt = audit.catalog().find(image => image.description === "Final receipt")
const call = { type: "tool_use", id: "check-total", name: audit.tool(messages).name, input: { ids: [receipt.id] } }

// A custom agent can consume the bytes directly or append a native tool result.
const { ids } = parseCall(messages, call)
assert.deepEqual(audit.fetch(ids), [{ id: second.id, mime: "image/png", data: final }])
const [reply] = audit.result(messages, call)
assert.equal(reply.content[0].tool_use_id, call.id)
assert.equal(reply.content[0].content.find(part => part.type === "image").source.data, final)

const other = cam.session({ ...scope, tenant: "south" })
assert.deepEqual(other.catalog(), [])
assert.throws(() => other.fetch(ids), /unavailable/)
assert.throws(() => other.result(messages, call), /unavailable/)
cam.clear()
console.log("Retrieved the $91 receipt across providers. The other tenant could not access it.")
