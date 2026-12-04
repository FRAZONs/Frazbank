# Bank GenAI use cases

| Use case | Value | Data needed | Risk if wrong |
|---|---|---|---|
| Product and policy Q&A (implemented) | Faster self-service answers grounded in approved documents | Current product terms, fee schedules, policies | Incorrect fees, eligibility, or customer obligations |
| Recent transaction explanations (implemented) | Makes transaction history easier to understand | Authenticated customer's own transaction records | Privacy breach or invented transaction purpose |
| Internal support-agent document search | Helps staff find policy sections quickly | Access-controlled internal procedures | Unauthorized disclosure or stale guidance |

The prototype implements policy Q&A using retrieval-augmented generation and plain-language explanations using a narrowly scoped transaction tool. It must not approve or initiate transfers, approve lending, make investment recommendations, or provide individualized financial advice. Core banking actions remain deterministic API operations and require explicit user authorization.
