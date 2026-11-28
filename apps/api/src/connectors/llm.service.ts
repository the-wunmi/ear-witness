import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { AppError } from '../common/errors';
import { GatewayClient } from '../gateway/gateway.client';

const OllamaChat = z.object({ message: z.object({ content: z.string() }) });
const AnthropicMessage = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
});

export interface LlmReply {
  text: string;
  model: string;
}

/** Text completion through Ollama Cloud or Anthropic, whichever LLM_PROVIDER selects. */
@Injectable()
export class LlmService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly gateway: GatewayClient,
  ) {}

  get provider(): 'ollama' | 'anthropic' | null {
    const p = this.config.llm.provider;
    return p !== 'none' && this.gateway.canServe(p) ? p : null;
  }

  async completeJson(system: string, user: string): Promise<LlmReply> {
    const provider = this.provider;
    if (!provider) throw new AppError('llm_disabled', 'No language model configured', 503);
    return provider === 'ollama' ? this.ollama(system, user) : this.anthropic(system, user);
  }

  private async ollama(system: string, user: string): Promise<LlmReply> {
    const model = this.config.llm.ollamaModel;
    const res = await this.gateway.request('ollama', '/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        options: { temperature: 0 },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
      timeoutMs: this.config.llm.timeoutMs,
    });
    if (!res.ok) throw new AppError('llm_failed', `Ollama returned HTTP ${res.status}`, 502);
    const body = OllamaChat.parse(await res.json());
    return { text: body.message.content, model };
  }

  private async anthropic(system: string, user: string): Promise<LlmReply> {
    const model = this.config.llm.anthropicModel;
    const res = await this.gateway.request('anthropic', '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model,
        max_tokens: 1500,
        temperature: 0,
        system,
        messages: [{ role: 'user', content: user }],
      }),
      timeoutMs: this.config.llm.timeoutMs,
    });
    if (!res.ok) throw new AppError('llm_failed', `Anthropic returned HTTP ${res.status}`, 502);
    const body = AnthropicMessage.parse(await res.json());
    const text = body.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('');
    return { text, model };
  }
}
