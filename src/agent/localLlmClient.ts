export interface LocalChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export async function queryLocalLlm(
  endpoint: string,
  model: string,
  messages: LocalChatMessage[],
  signal?: AbortSignal
): Promise<string> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      temperature: 0.2,
    }),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(
      `Local LLM request failed (${response.status} ${response.statusText}): ${errText}`
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    message?: { content?: string };
  };

  return (
    data.choices?.[0]?.message?.content ||
    data.message?.content ||
    'No response returned from local LLM.'
  );
}
