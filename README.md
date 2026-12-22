# Local AI Agent with Multi-MCP Integration

একটি ছোট, সহজ ও এক্সপ্লোর করার মতো **Node.js CLI AI এজেন্ট**, যা যেকোনো OpenAI-compatible LLM এন্ডপয়েন্টের (যেমন Ollama, LM Studio, vLLM, Groq, OpenAI ইত্যাদি) সাথে যুক্ত হয়ে **একাধিক ফ্রি, অথেন্টিকেশন-বিহীন (No-Auth) MCP সার্ভারের** টুল ব্যবহার করতে পারে।

> পুরো প্রজেক্টটির সকল ডকুমেন্টেশন এই একটি ফাইলেই (`README.md`) রাখা হয়েছে।

---

## ১. মূল ফিচারসমূহ

* **সিম্পল ৩-ফাইল আর্কিটেকচার:** `index.js`, `mcp.js`, এবং `logger.js` — কোনো জটিল ফ্রেমওয়ার্ক নেই।
* **একাধিক ফ্রি No-Auth MCP সার্ভার:** শুরুতে একসাথে **Microsoft Learn** এবং **DeepWiki** MCP সার্ভারে প্যারালালি কানেক্ট হয়। একটি সার্ভার ব্যর্থ হলেও অন্যটি চালু থাকে।
* **টুল নাম-কলিশন সুরক্ষা (Namespacing):** প্রতিটি টুলের নামের সাথে সার্ভারের নাম যুক্ত হয় (`microsoft-learn__*`, `deepwiki__*`), যাতে লগ দেখে ও মডেলের জন্য বোঝা সহজ হয় কোন টুল কোন সার্ভারের।
* **নিরাপদ এজেন্ট লুপ:** রিকার্সনের বদলে `while`/`for` লুপ এবং `MAX_TOOL_STEPS` সীমা আছে, যাতে ছোট লোকাল মডেল অসীম লুপে আটকে না যায়।
* **সঠিক আর্গুমেন্ট ভ্যালিডেশন:** LLM ভুল JSON দিলে ক্র্যাশ বা ভুল কল না করে সরাসরি এরর মেসেজটি মডেলে ফেরত পাঠায়।
* **বড় আউটপুট ট্রাঙ্কেশন:** `MAX_TOOL_OUTPUT_CHARS` দিয়ে MCP থেকে আসা বিশাল রেসপন্স সীমিত রাখা হয়, যাতে লোকাল মডেলের কনটেক্সট ওভারফ্লো না হয়।
* **প্যারালাল টুল এক্সিকিউশন:** মডেল একসাথে একাধিক টুল কল করলে `Promise.all` দিয়ে একত্রে রান হয়।
* **রিজনিং ট্যাগ ফিল্টার:** `<think>...</think>` এবং `<thought>...</thought>` (এমনকি অসম্পূর্ণ খোলা ট্যাগসহ) আউটপুট থেকে মুছে দেয়।
* **পরিষ্কার শাটডাউন:** `q`/`quit`/`exit` অথবা `Ctrl+C` (`SIGINT`) / `SIGTERM` চাপলে সব MCP কানেকশন নিরাপদে বন্ধ হয়।

---

## ২. ফাইল স্ট্রাকচার

```text
local-ai-agent-mcp/
├── index.js        # CLI চ্যাট লুপ, OpenAI ক্লায়েন্ট, টুল-কলিং লুপ ও শাটডাউন
├── mcp.js          # মাল্টি-সার্ভার MCP কানেকশন, টুল রেজিস্ট্রি ও টুল এক্সিকিউশন
├── logger.js       # কনসোল + ফাইল লগার (agent.log)
├── package.json    # প্রজেক্ট মেটাডেটা ও ডিপেন্ডেন্সি
├── .gitignore      # node_modules, .env, prompt.txt, agent.log ইত্যাদি ইগনোর করা
└── README.md       # এই একক ডকুমেন্টেশন ফাইল
```

---

## ৩. কাজের প্রবাহ (Architecture Flow)

```mermaid
flowchart TD
    Start["node index.js"] --> Connect["mcp.js: connectAllServers()"]
    Connect --> MS["Microsoft Learn MCP\n(learn.microsoft.com/api/mcp)"]
    Connect --> DW["DeepWiki MCP\n(mcp.deepwiki.com/mcp)"]
    MS --> Registry["toolRegistry (Map)\n+ OpenAI tool schemas"]
    DW --> Registry
    Registry --> Loop["CLI Prompt Loop (readline)"]
    Loop -->|"User prompt"| LLM["OpenAI-compatible LLM"]
    LLM -->|"Final answer"| Clean["stripReasoningTags() -> Print"]
    Clean --> Loop
    LLM -->|"tool_calls (max MAX_TOOL_STEPS)"| Exec["executeToolCall() -> callMcpTool()"]
    Exec -->|"Role: tool result"| LLM
```

### প্রতিটি ফাইলের দায়িত্ব সংক্ষেপে

1. **[`index.js`](./index.js)**
   * `.env` লোড করে `OpenAI` ক্লায়েন্ট তৈরি করে।
   * `toOpenAITools()` দিয়ে MCP টুলগুলোকে OpenAI `function` স্কিমায় রূপান্তর করে।
   * `parseArguments()` দিয়ে টুল আর্গুমেন্ট strict JSON object হিসেবে যাচাই করে।
   * `runAgentTurn()` লুপের মাধ্যমে মডেল ও টুলগুলোর মধ্যে সর্বোচ্চ `MAX_TOOL_STEPS` বার কথা বলে।
   * `saveConversationSnapshot()` দিয়ে `./prompt.txt`-এ কথোপকথনের JSON স্ন্যাপশট সেভ করে (ডিফল্ট চালু)।
2. **[`mcp.js`](./mcp.js)**
   * `MCP_SERVERS` অ্যারেতে সব MCP সার্ভারের কনফিগারেশন থাকে।
   * `connections` Map-এ প্রতিটি অ্যাক্টিভ MCP ক্লায়েন্ট এবং `toolRegistry` Map-এ `exposedName -> { serverName, originalName }` রাখা হয়।
   * `buildExposedToolName()` টুলের নামকে `<server>__<tool>` ফরম্যাটে বানায় (সর্বোচ্চ ৬৪ অক্ষর)।
   * `callMcpTool()` নির্দিষ্ট সার্ভার খুঁজে বের করে টুল কল করে, দরকার হলে রিকানেক্ট করে, এবং `durationMs` লগ করে।
3. **[`logger.js`](./logger.js)**
   * `log`, `info`, `warn`, `error`, এবং `tool` মেথড সরবরাহ করে।
   * প্রতিটি লাইনে UTC তারিখ ও সময় (`YYYY-MM-DD HH:mm:ss.sss`) যুক্ত করে কনসোল এবং `agent.log`-এ লেখে।
   * ফাইল রাইট এরর হলে কনসোল স্প্যাম না করে একবার সতর্কবার্তা দেখায়।

---

## ৪. যুক্ত করা ফ্রি MCP সার্ভারসমূহ (No Auth)

এই প্রজেক্টে দুটি সম্পূর্ণ ফ্রি ও রিমোট **Streamable HTTP** MCP সার্ভার ব্যবহার করা হয়েছে—কোনোটির জন্যই API Key, অ্যাকাউন্ট বা OAuth লগইন লাগে না।

| সার্ভারের নাম | ডিফল্ট URL | প্রোটোকল | অথেন্টিকেশন | প্রধান টুলসমূহ | কখন ব্যবহার হবে |
| --- | --- | --- | --- | --- | --- |
| `microsoft-learn` | `https://learn.microsoft.com/api/mcp` | Streamable HTTP | নেই | অফিসিয়াল Microsoft/Azure ডক সার্চ, কোড স্যাম্পল সার্চ, ডক ফেচ | Azure, .NET, TypeScript, PowerShell, Microsoft Learn ডকুমেন্টেশন খোঁজার জন্য |
| `deepwiki` | `https://mcp.deepwiki.com/mcp` | Streamable HTTP | নেই | `read_wiki_structure`, `read_wiki_contents`, `ask_wiki_question` | যেকোনো **পাবলিক GitHub রিপোজিটরি** (`owner/repo`) সম্পর্কে জানা বা প্রশ্ন করার জন্য |

> **নোট:** DeepWiki-এর `ask_wiki_question` টুলটি আগে `ask_question` নামে পরিচিত ছিল; অফিশিয়াল সার্ভার এখন `ask_wiki_question` লিস্ট করে। DeepWiki শুধু পাবলিক GitHub রিপোজিটরির জেনারেটেড উইকি থেকে উত্তর দেয়, প্রাইভেট রিপোজিটরি নয়।

---

## ৫. সেটআপ ও ইনস্টলেশন

### প্রয়োজনীয়তা
* **Node.js** (v18+ রিকমেন্ডেড; `node:readline/promises` ও `fetch` সাপোর্টের জন্য)
* ইন্টারনেট কানেকশন (রিমোট MCP সার্ভারগুলোতে যুক্ত হওয়ার জন্য)
* একটি OpenAI-compatible LLM সার্ভার (যেমন লোকাল Ollama / LM Studio অথবা যেকোনো ক্লাউড API)

### ধাপ ১: ডিপেন্ডেন্সি ইনস্টল করুন

```bash
npm install
```

### ধাপ ২: `.env` ফাইল তৈরি করুন

প্রজেক্ট রুটে একটি `.env` ফাইল বানিয়ে আপনার LLM অনুযায়ী মান বসান (`.env` ফাইল `.gitignore`-এ আছে, তাই গিটে কমিট হবে না):

```env
# আবশ্যিক (আপনার LLM এন্ডপয়েন্ট অনুযায়ী)
BASE_URL=http://localhost:11434/v1
MODEL=qwen3:8b
KEY=not-needed

# ঐচ্ছিক: MCP সার্ভার URL ওভাররাইড করতে চাইলে
# MICROSOFT_MCP_URL=https://learn.microsoft.com/api/mcp
# DEEPWIKI_MCP_URL=https://mcp.deepwiki.com/mcp

# ঐচ্ছিক: এজেন্ট ও লগ কনফিগারেশন
# MAX_TOOL_STEPS=8
# MAX_TOOL_OUTPUT_CHARS=12000
# SAVE_SNAPSHOT=true
# SNAPSHOT_FILE=./prompt.txt
# LOG_FILE=./agent.log
```

### সব এনভায়রনমেন্ট ভেরিয়েবলের তালিকা

| ভেরিয়েবল | বাধ্যতামূলক? | ডিফল্ট | বিবরণ |
| --- | --- | --- | --- |
| `BASE_URL` | হ্যাঁ (লোকাল LLM-এর জন্য) | OpenAI ডিফল্ট | OpenAI-compatible API বেস URL (যেমন `http://localhost:11434/v1`) |
| `MODEL` | হ্যাঁ | — | যে মডেলের নাম ব্যবহার হবে (tool calling সাপোর্ট করা মডেল লাগবে) |
| `KEY` | না | `not-needed` | API Key (লোকাল সার্ভারে সাধারণত দরকার হয় না) |
| `MICROSOFT_MCP_URL` | না | `https://learn.microsoft.com/api/mcp` | Microsoft Learn MCP URL (পুরনো `MCP_SERVER_URL`-ও ফলব্যাক হিসেবে কাজ করে) |
| `DEEPWIKI_MCP_URL` | না | `https://mcp.deepwiki.com/mcp` | DeepWiki MCP URL |
| `MAX_TOOL_STEPS` | না | `8` | এক টার্নে সর্বোচ্চ কতবার টুল-কল সাইকেল চলবে |
| `MAX_TOOL_OUTPUT_CHARS` | না | `12000` | প্রতিটি টুল রেসপন্সের সর্বোচ্চ অক্ষর সংখ্যা |
| `SAVE_SNAPSHOT` | না | `true` | `false` করলে `prompt.txt` লেখা বন্ধ থাকবে |
| `SNAPSHOT_FILE` | না | `./prompt.txt` | কনভার্সেশন স্ন্যাপশট ফাইলের পাথ |
| `LOG_FILE` | না | `./agent.log` | লগ ফাইলের পাথ |

---

## ৬. রান করার নিয়ম ও উদাহরণ প্রম্পট

```bash
npm start
```

সফলভাবে চালু হলে লগে দেখতে পাবেন কতগুলো MCP সার্ভার থেকে কতগুলো টুল লোড হয়েছে:

```text
ℹ️ [INFO] [...] MCP server "microsoft-learn" connected (...)
ℹ️ [INFO] [...] MCP server "deepwiki" connected (...)
ℹ️ [INFO] [...] Loaded X tool(s) from 2/2 MCP server(s).
Enter your prompt (type "q" to quit):>
```

### পরীক্ষা করার মতো উদাহরণ প্রম্পট

* **Microsoft Learn MCP পরীক্ষা করতে:**
  * `Search Microsoft Learn docs for Azure Functions Node.js v4 quickstart`
  * `Show me a C# code sample for HttpClient with IHttpClientFactory from Microsoft docs`
* **DeepWiki MCP পরীক্ষা করতে:**
  * `Use DeepWiki to explain the wiki structure of facebook/react`
  * `Ask DeepWiki how middleware works in expressjs/express`
* **দুটি MCP একসাথে পরীক্ষা করতে:**
  * `Compare what Microsoft Learn says about OpenTelemetry in Node.js with how open-telemetry/opentelemetry-js is structured on DeepWiki.`
* **বের হওয়ার জন্য:** `q`, `quit`, `exit` লিখে Enter চাপুন অথবা `Ctrl+C` চাপুন। (শুধু Enter চাপলে প্রোগ্রাম আর বন্ধ হবে না।)

---

## ৭. নতুন আরেকটি ফ্রি MCP সার্ভার যোগ বা বাদ দেওয়ার নিয়ম

`mcp.js` ফাইলের উপরের `MCP_SERVERS` অ্যারেতে একটি অবজেক্ট যোগ করলেই নতুন যেকোনো **Streamable HTTP** MCP সার্ভার স্বয়ংক্রিয়ভাবে যুক্ত হয়ে যাবে:

```js
const MCP_SERVERS = [
  {
    name: 'microsoft-learn',
    url:
      process.env.MICROSOFT_MCP_URL ||
      process.env.MCP_SERVER_URL ||
      'https://learn.microsoft.com/api/mcp',
    description: 'Official Microsoft Learn documentation and code samples',
  },
  {
    name: 'deepwiki',
    url: process.env.DEEPWIKI_MCP_URL || 'https://mcp.deepwiki.com/mcp',
    description: 'Wiki structure, docs, and Q&A for public GitHub repositories',
  },
  // নতুন সার্ভার যোগ করার উদাহরণ:
  // {
  //   name: 'my-mcp',
  //   url: 'https://example.com/mcp',
  //   description: 'Short description of this server',
  // },
];
```

* কোনো সার্ভার বাদ দিতে চাইলে শুধু সেই অবজেক্টটি কমেন্ট বা মুছে দিন।
* `name`-এ ছোটহাতের ইংরেজি অক্ষর, সংখ্যা বা `-` ব্যবহার করা ভালো, যাতে `<name>__<tool>` নামটি পরিষ্কার ও ৬৪ অক্ষরের মধ্যে থাকে।

---

## ৮. লগ ও ডিবাগিং

* **`agent.log`:** সব ইনফো, ওয়ার্নিং, এরর, টুল এক্সিকিউশন আর্গুমেন্ট ও `durationMs` এখানে সেভ হয়।
* **`prompt.txt`:** প্রতি ধাপে পুরো `messages` অ্যারে (system, user, assistant, tool) JSON আকারে সেভ হয়—মডেল ঠিক কী পাঠাচ্ছে ও পাচ্ছে তা দেখার জন্য দারুণ কাজের।
* দুটো ফাইলই `.gitignore`-এ থাকায় রিপোজিটরিতে কমিট হবে না।
* লগ/স্ন্যাপশট না চাইলে `.env`-এ `SAVE_SNAPSHOT=false` দিন।

---

## ৯. সাধারণ সমস্যা ও সমাধান (Troubleshooting)

1. **`MCP server "..." connection failed`**
   * ইন্টারনেট কানেকশন, ফায়ারওয়াল/প্রক্সি, অথবা সার্ভার URL সঠিক আছে কিনা যাচাই করুন। একটি সার্ভার ফেল করলেও বাকিগুলো কাজ করবে।
2. **মডেল কোনো টুল কল করছে না**
   * আপনার নির্বাচিত `MODEL` অবশ্যই **function / tool calling** সাপোর্ট করে এমন হতে হবে (যেমন `qwen2.5`, `qwen3`, `llama3.1+`, `gpt-4o-mini` ইত্যাদি)।
3. **লোকাল মডেলের কনটেক্সট ওভারফ্লো বা ধীর রেসপন্স**
   * `.env`-এ `MAX_TOOL_OUTPUT_CHARS` কমিয়ে দিন (যেমন `4000`) এবং `MAX_TOOL_STEPS=4` সেট করুন।
4. **রিকারেন্ট `Invalid JSON arguments` ওয়ার্নিং**
   * ছোট মডেলে কখনো কখনো ভুল JSON আসে; এজেন্ট এটি ধরে মডেলে এরর পাঠায় যাতে মডেল পরের ধাপে ঠিক করতে পারে। বারবার ঘটলে আরও সক্ষম মডেল ব্যবহার করুন।
5. **কোনো সার্ভারকে শুধু OAuth বা API Key ছাড়া ব্যবহার করা যায় না**
   * এই প্রজেক্টের বর্তমান `StreamableHTTPClientTransport` সেটআপটি auth-free রিমোট MCP সার্ভারের জন্য তৈরি। OAuth/API key লাগলে ট্রান্সপোর্টে কাস্টম হেডার বা OAuth প্রোভাইডার যোগ করতে হবে।

---

## ১০. এই ব্রাঞ্চে (`refactor/multi-mcp`) কী কী পরিবর্তন হয়েছে

* একক `Microsoft Learn` কোডকে জেনেরিক মাল্টি-সার্ভার `MCP_SERVERS` আর্কিটেকচারে রিফ্যাক্টর করা হয়েছে।
* দ্বিতীয় ফ্রি, নো-অথ রিমোট MCP সার্ভার হিসেবে **DeepWiki MCP** (`https://mcp.deepwiki.com/mcp`) যুক্ত করা হয়েছে।
* ডুপ্লিকেট আর্গুমেন্ট পার্সিং সরিয়ে একক strict `parseArguments()` রাখা হয়েছে।
* রিকার্সিভ `run` ↔ `toolsCall` বদলে নিরাপদ `MAX_TOOL_STEPS` সহ ইটারেটিভ লুপ করা হয়েছে।
* বড় টুল আউটপুট ট্রাঙ্কেশন, প্যারালাল টুল কল (`Promise.all`), এবং `SIGINT`/`SIGTERM` গ্রেসফুল শাটডাউন যোগ করা হয়েছে।
* `logger.js`-এ পূর্ণ তারিখসহ টাইমস্ট্যাম্প এবং একবার সতর্কতা দেখানোর নিরাপদ ফাইল-রাইট যোগ করা হয়েছে।
* এই একটি `README.md` ফাইলেই সম্পূর্ণ বিস্তারিত ডকুমেন্টেশন যুক্ত করা হয়েছে।
