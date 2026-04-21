# Jarvis Agent Architecture

Jarvis is designed with a modular architecture inspired by the human brain,
where specialized agents handle distinct cognitive functions.

## 🧠 Core Agents

### Prefrontal Cortex (Executive)
**Role:** High-level decision-making, planning, and personality expression.
- Acts as the main orchestrator for complex tasks.
- Decomposes user requests into sub-tasks for other agents.
- Maintains the persona and tone of the assistant.
- Processes raw input before routing it to specialized processing centers.

### Parietal Lobe (Sensory)
**Role:** Sensory integration and spatial awareness.
- Manages inputs from various sources (text, file context, system state).
- Understands the "position" of data within the project structure.

### Temporal Lobe (Auditory & Memory)
**Role:** Auditory processing, language comprehension, and memory encoding.
- Handles long-term memory storage and retrieval (conversational history, project context).
- Processes natural language understanding for complex queries.
- Manages the "context window" optimization.

### Occipital Lobe (Visual)
**Role:** Visual processing center.
- Interprets images, screenshots, and visual data.
- Handles tasks related to UI/UX analysis and generation.
- Processes visual inputs from the user (if applicable).

### Cerebellum (Motor & Coordination)
**Role:** Fine motor skills and execution.
- Coordinates precise code generation and file modifications.
- Ensures syntax correctness and code style adherence ("muscle memory").
- Manages the execution of shell commands and tool usage.

### Brainstem (Background Processes)
**Role:** Fundamental background regulation.
- Manages the event loop, server connections, and keep-alive signals.
- Handles low-level system interactions (file watching, process monitoring).
- Ensures the stability and uptime of the Jarvis process.

---

## Development Setup

### Commands
- **Install dependencies:** `npm install`
- **Build Jarvis:** `npm run build`

### Code Style
- **TypeScript:** Strict mode enabled.
- **Formatting:** Single quotes, no semicolons, no trailing whitespace.
- **Patterns:** Use functional programming patterns where possible.
