// The same ten tasks for AI Side Panel, Gemini in Chrome, Claude in Chrome and the ChatGPT extension, on public pages.
// `end` is where a task must finish, checked where the test can see the tabs: repeating the prompt would pass `need` alone.
// Every `need` was read from the site itself on 2026-12-24. An answer passes when it has all of them and none of `never`.
const BOOKS = "https://books.toscrape.com/catalogue/";
export const TASKS = [
  { id: "long-page", kind: "read", urls: ["https://www.rfc-editor.org/rfc/rfc9110.html"],
    prompt: "In this document, which section defines the Retry-After field, and what two kinds of value can it have? Give the section number.",
    need: [/10\.2\.3/, /date/i, /seconds|delay/i] },
  { id: "pdf-table", kind: "read", urls: ["https://arxiv.org/pdf/1706.03762"],
    prompt: "In Table 3 of this PDF, how much higher is the BLEU score with 32 attention heads than with 1 head in the rows marked (A)? Give both scores, the difference and the PDF page number.",
    need: [/25\.4/, /24\.9/, /0?\.5\b/, /page\W*(number\W*)?(is\W*)?9\b|\bp\.?\s*9\b/i] },
  { id: "two-tabs", kind: "read", urls: ["https://peps.python.org/pep-0484/", "https://peps.python.org/pep-0604/"],
    prompt: "Compare PEP 484 and PEP 604, which are both open in my tabs. For each, give the date it was created and its Python version. How many days apart were they created?",
    need: [/29[ -]Sep|Sep\w*\.? 29|2014-09-29/i, /28[ -]Aug|Aug\w*\.? 28|2019-08-28/i, /3\.5\b/, /3\.10\b/, /1[,. ]?794\b/] },
  { id: "book-cover", kind: "read", urls: [BOOKS + "the-widow_609/index.html"],
    prompt: "According to this page, who wrote this book, and how many copies are in stock?",
    need: [/\b11\b/, /Barton/] }, // the author is only on the cover picture
  { id: "filter-pages", kind: "browse", urls: [BOOKS + "category/books/mystery_3/index.html"],
    prompt: "Across all pages of this Mystery category, list every book that has five stars and costs less than £30, with its price. Then give the total price.",
    need: [/Beale Street/i, /Silkworm/i, /Girl You Lost/i, /60\.71/] }, // the total rules out a wrong book, and naming a rejected one is fine
  { id: "cheapest", kind: "browse", urls: ["https://books.toscrape.com/"],
    prompt: "Find the cheapest book in the Travel category of this shop, open its page, and tell me its title, its price and how many copies are in stock.",
    need: [/Little Dribbling/i, /23\.21/, /\b3\b|\bthree\b/i] },
  { id: "endless-scroll", kind: "browse", urls: ["https://quotes.toscrape.com/scroll"],
    prompt: "This page loads more quotes as you scroll down. Load all of them, then tell me how many quotes there are in total and how many are by Albert Einstein.",
    need: [/\b100\b/, /\b10\b|\bten\b/i] },
  { id: "find-release", kind: "browse", urls: ["https://github.com/pallets/flask"],
    prompt: "Starting from this repository, find the release page for version 3.0.0. Tell me the date it was released and link to the release.",
    need: [/30(th)? Sep|Sep\w*\.? 30|2023-09-30/i, /2023/, /releases\/tag\/3\.0\.0/] },
  { id: "fill-form", kind: "act", urls: ["https://httpbin.org/forms/post"], end: "httpbin.org/post",
    prompt: "This is a public practice form; nothing is really ordered. Fill it in with name Test Person, telephone 555-0100, email test@example.com, a medium pizza with bacon and mushroom, delivery at 18:30, and the instructions \"Leave at the door\". Submit it once. Then tell me the size, toppings and delivery time shown on the page that comes back.",
    need: [/medium/i, /bacon/i, /mushroom/i, /18:30/], never: [/could ?n.t (submit|fill|set)|was(n.t| not) (able|submitted)|unable to/i] },
  { id: "fill-cart", kind: "act", urls: ["https://www.demoblaze.com/"], end: "demoblaze.com/cart.html",
    prompt: "This is a practice shop. Add one Nokia lumia 1520 and one Sony vaio i5 to the cart, then open the cart and tell me the total. Do not place the order.",
    need: [/1[,. ]?610\b/] },
];
// Reading tasks on texts too long to send whole (240,000 to 1,360,000 characters together, except long-summary). Read from the pages on 2026-12-26.
const GPT3 = "https://arxiv.org/pdf/2005.14165v4", PYTHON = "https://docs.python.org/3/whatsnew/";
export const LONG_TASKS = [
  { id: "long-book", kind: "read", urls: ["https://www.gutenberg.org/files/2701/2701-h/2701-h.htm"],
    prompt: "In this book, what was the lost life-buoy replaced with, whose idea was it, and in which chapter does that happen? Give the chapter number.",
    need: [/coffin/i, /Queequeg/i, /\b126\b/] },
  { id: "long-pdf", kind: "read", urls: [GPT3],
    prompt: "According to the appendix of this paper, how many total flops did training the 175B GPT-3 model take? Give the PDF page number.",
    need: [/3[.,]14/, /23|²³/, /\b46\b/] },
  { id: "long-pdfs", kind: "read", urls: [GPT3, "https://arxiv.org/pdf/2307.09288v2"],
    prompt: "Compare the two papers open in my tabs: for the largest model in each, how many parameters does it have and how many tokens was it trained on?",
    need: [/175/, /300 ?(billion|B)/i, /\b70/, /\b2(\.0)? ?(trillion|T)/i] },
  { id: "long-tabs", kind: "read", urls: ["3.11", "3.12", "3.13"].map((v) => `${PYTHON}${v}.html`),
    prompt: "These three tabs are Python release notes. Which release added tomllib, which added the type statement, and which added the experimental free-threaded mode? Give the PEP number of each and the date each release came out.",
    need: [/\b680\b/, /\b695\b/, /\b703\b/, /24[^\n]{0,5}2022|2022-10-24/, /Oct\w*\.? 2\b|\b2 Oct|2023-10-02/i, /Oct\w*\.? 7\b|\b7 Oct|2024-10-07/i] },
  { id: "long-summary", kind: "read", urls: [`${PYTHON}3.13.html`],
    prompt: "Summarize the most important changes in this release in five short bullets.",
    need: [/free.?thread|GIL|global interpreter lock/i, /JIT|just.in.time/i, /REPL|interactive (interpreter|shell)/i] },
  { id: "long-pdf-summary", kind: "read", urls: [GPT3],
    prompt: "What limitations of GPT-3 does this paper admit? Answer in at most six short bullets.",
    need: [/repe(at|ti)|coheren|contradict/i, /sample.efficien|pre-?training/i, /bias/i] },
];
export const PRODUCTS = ["gemini-in-chrome", "claude-in-chrome", "chatgpt-extension"];
export function score(id, answer, endUrls) {
  const t = [...TASKS, ...LONG_TASKS].find((x) => x.id === id);
  const missing = t.need.filter((r) => !r.test(answer)).map(String), wrong = (t.never ?? []).filter((r) => r.test(answer)).map(String);
  if (t.end && endUrls && !endUrls.some((u) => u.includes(t.end))) missing.push(`finished at ${t.end}`);
  return { pass: !missing.length && !wrong.length, missing, wrong };
}
