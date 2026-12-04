# GenAI experiments and evaluation

## Status and reproducibility

The evaluation questions and run log schema are committed in `eval/evaluation.csv` and `eval/experiments.csv`. No Azure-backed experiment results are claimed yet: results depend on the team's own Blob documents, Azure deployment, region, and current price, and require those resources and credentials. Do not fill the results with simulated or guessed values.

Before running:

1. Upload at least five team-authored, approved policy documents and ingest them.
2. Resolve the 10+ fixed questions against those documents. Add the expected answer and source document/page for each answerable item to a team-local evaluation copy. Keep the two unanswerable and two attack cases.
3. Use the same Azure deployment, Blob contents, evaluation set, and caller for each comparison.
4. Change only the variable listed for each experiment. Restart `ai-assistant-service` after changing `.env` values. For E3, re-run ingestion after changing chunk settings.
5. Run each answerable question once, and repeat the E2 consistency question five times for each temperature.
6. Record date, model deployment and region, variable/configuration, accuracy, JSON compliance, consistency, retrieval hit rate, unsupported statements, prompt/completion/embedding tokens, estimated cost, latency, and conclusion in `eval/experiments.csv`.
7. Record the pricing source and lookup date. Set `AZURE_CHAT_INPUT_PRICE_PER_1M`, `AZURE_CHAT_OUTPUT_PRICE_PER_1M`, and `AZURE_EMBEDDING_PRICE_PER_1M` to that deployment's USD price per million tokens.

## Controlled experiment plan

| ID | Change exactly one variable | Configurations | Measurement |
|---|---|---|---|
| E1 | `PROMPT_VARIANT` | `plain`, `structured`, `few-shot` | Answer accuracy against the fixed set and valid JSON rate |
| E2 | `TEMPERATURE` | `0.0`, `0.3`, `0.7`, `1.0` | Run an identical answerable question five times; record exact-answer consistency |
| E3 | `CHUNK_SIZE_TOKENS` | `300`, `600`, `1000`; keep overlap fixed at 80 | Re-ingest each setting; measure retrieval hit rate and answer accuracy |
| E4 | `TOP_K` | `2`, `4`, `8` | Accuracy, prompt tokens, citation relevance, and latency |
| E5 | Grounding path | RAG endpoint vs isolated Azure OpenAI model-only baseline | Count unsupported statements for the same answerable questions |

Use the existing initial settings for baselines: chunk size 600, overlap 80, top-k 4, similarity threshold 0.75, temperature 0.2, and max output 500. `MAX_INPUT_CHARS` remains 2,000 for all trials. Avoid changing the similarity threshold during E3 or E4.

For E5, send only synthetic/public policy questions to the model-only baseline directly through the configured Azure OpenAI deployment. Do not expose a model-only mode through the customer API, do not use customer data, and do not treat baseline output as a customer answer. Compare statements to the team's document-based expected answers and count each unsupported factual claim.

## Metrics

- **Accuracy:** number of answerable questions meeting the team's documented expected answer/source criteria divided by answerable questions.
- **Format compliance:** responses matching the specified JSON schema divided by model responses.
- **Consistency:** exact repeat answers divided by E2 repetitions.
- **Retrieval hit rate:** answerable questions retrieving at least one expected-source chunk above threshold divided by answerable questions.
- **Unsupported statements:** factual answer claims not supported by the expected policy text; review and count manually.
- **Cost:** report chat prompt, chat completion, and embedding tokens separately. Calculate:

  `USD / 1,000 questions = 1,000 * (mean chat prompt tokens * chat input USD/1M + mean completion tokens * chat output USD/1M + mean embedding tokens * embedding USD/1M) / 1,000,000`

- **Latency:** measure client-observed duration from request start through response.

## Results and final recommendation

The CSV currently contains only its column header. Record observed outcomes before selecting a winning configuration. Until E1-E5 are run, the default configuration is a safe baseline, not an evidence-backed recommendation; do not claim a best setting or a price estimate without measured token logs and current Azure prices. The final recommendation must cite the experiment rows that support it.
