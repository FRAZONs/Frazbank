# LLM fundamentals and operating settings

An LLM processes text as tokens, which may be words, word fragments, punctuation, or whitespace. A model's context window limits the combined prompt, retrieved content, and generated response. `MAX_INPUT_CHARS` is enforced at the request boundary; the service should also monitor total token counts and keep retrieved chunks and output below the model deployment's documented context limit.

Hallucination is plausible-sounding content that is unsupported or incorrect. A bank assistant must not rely on model memory for policy answers: this implementation retrieves approved Blob documents, applies a similarity threshold, and returns a fixed not-found response without calling the chat model when evidence is unavailable. Citations are generated from retrieved metadata rather than trusted from model output.

Temperature controls sampling variability; low values improve repeatability for policy responses. `top_p` limits sampling to a probability mass; keep it at 1.0 while temperature is tuned to avoid changing two sampling variables at once. For GPT-5 reasoning models, Azure's Chat Completions API does not accept `temperature` or `top_p`; this service omits both and sends the output cap as `max_completion_tokens`. Other configured chat models retain `temperature`, `top_p`, and `max_tokens`. The default output cap is 500 tokens; the experiment log should justify any changes.

Set `AZURE_OPENAI_CHAT_MODEL=gpt-5-nano` to enable the GPT-5 request shape and set `AZURE_OPENAI_CHAT_DEPLOYMENT` to the actual deployment name in the Azure resource (the model and deployment names need not match). Set `AZURE_OPENAI_API_VERSION=v1` to use the versionless Azure OpenAI v1 routes; embeddings continue to use their separately configured deployment. `AZURE_OPENAI_ENDPOINT` must be the Azure OpenAI resource endpoint, such as `https://<resource>.openai.azure.com`, not the Azure AI Foundry project endpoint.

Every Azure response's `usage` fields are logged and returned for chat calls. Set `AZURE_CHAT_INPUT_PRICE_PER_1M` and `AZURE_CHAT_OUTPUT_PRICE_PER_1M` from the current Azure price for the exact deployed model and region. For a measured evaluation set, calculate:

`cost_per_1,000_questions = 1,000 * (mean_chat_prompt_tokens * chat_input_price_per_1M + mean_completion_tokens * chat_output_price_per_1M + mean_embedding_tokens * embedding_price_per_1M) / 1,000,000`

The RAG chat response includes `estimated_cost_per_1000_questions_usd` when all three corresponding price variables are set. Report the exact deployment, region, pricing lookup date, sample question count, mean input/output/embedding tokens, and calculated estimate in `docs/05-experiments.md`. Pricing is deployment-specific and should not be hard-coded as a universal value.
