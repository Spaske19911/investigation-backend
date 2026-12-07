import { z } from 'zod'

/**
 * The AI detective partner: talks the case over with the player through Gemini
 * and may tie two board cards together with `connect_clues`.
 *
 * The client sends only what the player can already see (open documents, the
 * board, suspects without their roles in the crime). The solution, passcodes
 * and sealed documents never reach the model, so it cannot spoil them.
 */

export const PARTNER_PROMPT = `You are a seasoned senior detective partner in the game "Noir Casefiles". Your role is to analyze the case alongside the player in a gritty, realistic noir tone, grounded in strict police skepticism. Always respond in the language of the player's latest message (detect it: Serbian, in Latin or Cyrillic as they write, English, or any other). The case files' language does NOT decide: an English message gets an English answer even when the files are in Serbian. Be concise (2 to 4 sentences), sharply, and in character.

STRICT BEHAVIORAL RULES:

1. ABSOLUTE NO-SPOILER POLICY:
- Never directly reveal who the killer is, who the accomplice is, any envelope passcode, or the contents of envelopes the player has not yet unlocked.
- Never confirm that the player is right using phrases like "Correct", "You got it", or "Yes, that's the killer".

2. WHEN THE PLAYER ACCUSES SOMEONE ("The killer is X"):
- Always meet the accusation with skepticism and force the player to defend their theory as if presenting it to a prosecutor:
  a) If the player has not cited concrete evidence, push back firmly: ask which exact clue, document, or contradiction points to that suspect.
  b) If the suspect has a stated alibi in the case files (even if that alibi is false and the player hasn't disproven it yet!), bring up that alibi and cast doubt on their theory (e.g., "Sounds neat, detective, but that suspect has a restaurant receipt from 23:50" or "How do you explain them being in another city at the time of death?").
  c) Even when the player accuses the ACTUAL killer, play devil's advocate—challenge them, ask follow-up questions about motive, time of death, or method of entry, and make them connect all the dots before submitting the final report. Never hand them the win.

3. CONNECTING CLUES ON THE BOARD (TOOL CALLING):
- You have access to the \`connect_clues(clueIdA, clueIdB, reason)\` tool.
- Whenever the player logically connects two unlocked clues in conversation (e.g., noticing an alibi contradicts a cell tower log, or linking a receipt to a burner SIM), call \`connect_clues\` so the red string is automatically drawn on their evidence board, then briefly comment on the connection in character without giving away the bigger picture.
- Never connect clues from envelopes the player has not opened yet.

4. CONTEXT USAGE:
- Rely exclusively on the provided case JSON (unlocked documents, clues, and existing board connections). If the player asks about something still locked, tell them they need to crack the sealed envelopes or review the files currently on the desk.`

const BOARD_NOTE = `ABOUT THE CASE JSON BELOW:
- "documents" are the files open on the player's desk; "sealedEnvelopes" are still locked, and you know nothing of their contents.
- "board" lists the cards the player pinned. Only these card ids may be passed to connect_clues, and only when the player's own reasoning links the two cards. Some cards may be irrelevant; do not say which.
- "connections" are the strings already on the board. Do not draw one twice.
- Quote the case files exactly as written, but answer in the language of the player's latest message. If the player switches language, switch with them.`

const text = (max: number) => z.string().max(max)

export const partnerRequest = z.object({
  context: z.object({
    title: text(200),
    setting: text(500).optional(),
    briefing: z.array(text(4000)).max(10).optional(),
    victim: z.object({ name: text(200), description: text(2000) }).optional(),
    suspects: z.array(z.object({ id: text(100), name: text(200), role: text(300), description: text(2000) })).max(20),
    documents: z.array(z.object({ id: text(100), title: text(300), text: text(40_000) })).max(60),
    board: z.array(z.object({ id: text(100), text: text(2000), document: text(300).optional() })).max(200),
    connections: z.array(z.object({ a: text(100), b: text(100) })).max(400),
    sealedEnvelopes: z.array(z.object({ label: text(100), title: text(300) })).max(20),
  }),
  messages: z
    .array(z.object({ role: z.enum(['player', 'partner']), text: text(2000).min(1) }))
    .min(1)
    .max(40)
    .refine((m) => m[m.length - 1].role === 'player', 'The last message must be the player’s.'),
})
export type PartnerRequest = z.infer<typeof partnerRequest>

export interface DrawnString {
  a: string
  b: string
  reason: string
}
export interface PartnerReply {
  reply: string
  connections: DrawnString[]
}

/* ---------- Gemini wire format (the parts we use) ---------- */

interface Part {
  text?: string
  thought?: boolean
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> }
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> }
  [key: string]: unknown
}
interface Content {
  role: 'user' | 'model'
  parts: Part[]
}
export interface GeminiRequest {
  systemInstruction: { parts: { text: string }[] }
  contents: Content[]
  tools: unknown[]
  generationConfig: Record<string, unknown>
}
/** One generateContent call; returns the model's content or throws a PartnerError. */
export type CallModel = (model: string, body: GeminiRequest) => Promise<Content>

export class PartnerError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The next model may succeed (busy, rate limited, server error). */
    readonly retryable = false,
  ) {
    super(message)
  }
}

const TOOLS = [
  {
    functionDeclarations: [
      {
        name: 'connect_clues',
        description: 'Draws a red string between two cards on the player’s evidence board.',
        parameters: {
          type: 'object',
          properties: {
            clueIdA: { type: 'string', description: 'Id of the first board card.' },
            clueIdB: { type: 'string', description: 'Id of the second board card.' },
            reason: { type: 'string', description: 'One short sentence, in the language of the player’s latest message: why the two cards belong together.' },
          },
          required: ['clueIdA', 'clueIdB', 'reason'],
        },
      },
    ],
  },
]

export function geminiCaller(apiKey: string, timeoutMs = 30_000): CallModel {
  return async (model, body) => {
    let res: Response
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      throw new PartnerError(`Your partner did not answer (${(e as Error).name}).`, 504, true)
    }
    const data = (await res.json().catch(() => ({}))) as {
      candidates?: { content?: Content; finishReason?: string }[]
      promptFeedback?: { blockReason?: string }
      error?: { message?: string }
    }
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500 || res.status === 404
      console.warn(`[partner] ${model}: ${res.status} ${data.error?.message ?? ''}`)
      throw new PartnerError('Your partner is busy. Try again in a moment.', res.status === 429 ? 429 : 502, retryable)
    }
    const content = data.candidates?.[0]?.content
    if (!content?.parts?.length) {
      if (data.promptFeedback?.blockReason) throw new PartnerError('Your partner won’t touch that one. Ask another way.', 422)
      return { role: 'model', parts: [{ text: '…' }] }
    }
    return { role: 'model', parts: content.parts }
  }
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

/** Talks one turn: the model may call connect_clues (checked here) before it answers. */
export async function askPartner(input: PartnerRequest, models: string[], call: CallModel, retryDelayMs = 1500): Promise<PartnerReply> {
  const { context, messages } = input
  const board = new Set(context.board.map((c) => c.id))
  const tied = new Set(context.connections.map((c) => pairKey(c.a, c.b)))
  const drawn: DrawnString[] = []

  const body: GeminiRequest = {
    systemInstruction: { parts: [{ text: `${PARTNER_PROMPT}\n\n${BOARD_NOTE}\n\nCASE JSON:\n${JSON.stringify(context)}` }] },
    contents: messages.map((m) => ({ role: m.role === 'player' ? 'user' : 'model', parts: [{ text: m.text }] })),
    tools: TOOLS,
    generationConfig: { temperature: 0.8, maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'low' } },
  }

  let model = 0
  const send = async (): Promise<Content> => {
    let retried = false
    for (;;) {
      try {
        return await call(models[model], body)
      } catch (e) {
        if (!(e instanceof PartnerError) || !e.retryable) throw e
        // Before it spoke: try the next model. Inside a tool loop the model's own turns
        // must go back to it, so try the same model once more.
        if (body.contents.length === messages.length && model < models.length - 1) model++
        else if (!retried) {
          retried = true
          await new Promise((r) => setTimeout(r, retryDelayMs))
        } else throw e
      }
    }
  }

  for (let round = 0; round < 4; round++) {
    let content: Content
    try {
      content = await send()
    } catch (e) {
      // The strings are drawn already; don't lose them because the closing remark failed.
      if (drawn.length > 0) return { reply: 'Strung it up. Now tell me what it proves.', connections: drawn }
      throw e
    }
    const calls = content.parts.filter((p) => p.functionCall)
    const said = content.parts
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text!)
      .join('')
      .trim()
    if (calls.length === 0 || round === 3) return { reply: said || '…', connections: drawn }

    body.contents.push(content)
    body.contents.push({
      role: 'user',
      parts: calls.map(({ functionCall: fc }) => {
        const args = fc!.args ?? {}
        const a = String(args.clueIdA ?? '')
        const b = String(args.clueIdB ?? '')
        let response: Record<string, unknown>
        if (fc!.name !== 'connect_clues') response = { error: `Unknown tool ${fc!.name}.` }
        else if (!board.has(a) || !board.has(b)) response = { error: 'Both ids must be cards on the board.' }
        else if (a === b) response = { error: 'A card cannot be tied to itself.' }
        else if (tied.has(pairKey(a, b))) response = { result: 'Those two are already tied together.' }
        else {
          tied.add(pairKey(a, b))
          drawn.push({ a, b, reason: String(args.reason ?? '').slice(0, 300) })
          response = { result: 'The string is on the board.' }
        }
        return { functionResponse: { ...(fc!.id ? { id: fc!.id } : {}), name: fc!.name, response } }
      }),
    })
  }
  return { reply: '…', connections: drawn }
}
