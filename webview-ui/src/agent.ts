declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
};

const vscode = acquireVsCodeApi();
const messagesEl = document.getElementById('messages') as HTMLDivElement;
const promptInput = document.getElementById('promptInput') as HTMLTextAreaElement;
const sendBtn = document.getElementById('sendBtn') as HTMLButtonElement;
const clearBtn = document.getElementById('clearBtn') as HTMLButtonElement;

function appendMessage(role: 'user' | 'assistant' | 'error', text: string) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;

  if (role === 'assistant') {
    const parts = text.split(/```(?:sql|yaml|yml)?\n([\s\S]*?)```/g);
    parts.forEach((part, idx) => {
      if (idx % 2 === 0) {
        if (part.trim()) {
          const span = document.createElement('span');
          span.textContent = part;
          div.appendChild(span);
        }
      } else {
        const pre = document.createElement('pre');
        pre.textContent = part.trim();
        div.appendChild(pre);

        const btn = document.createElement('button');
        btn.className = 'insert-btn';
        btn.textContent = 'Insert into Editor';
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'insertCode', code: part.trim() });
        });
        div.appendChild(btn);
      }
    });
  } else {
    div.textContent = text;
  }

  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function send() {
  const text = promptInput.value.trim();
  if (!text) return;
  promptInput.value = '';
  appendMessage('user', text);
  vscode.postMessage({ type: 'ask', text });
}

sendBtn.addEventListener('click', send);
promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send();
  }
});

clearBtn.addEventListener('click', () => {
  messagesEl.innerHTML = '';
  vscode.postMessage({ type: 'clear' });
});

window.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg.type === 'reply') {
    appendMessage('assistant', msg.text);
  } else if (msg.type === 'error') {
    appendMessage('error', msg.text);
  } else if (msg.type === 'prefill') {
    promptInput.value = msg.text;
    promptInput.focus();
  }
});
