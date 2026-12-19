---
type: regex
target: trace
pattern: '"name":"(?:Edit|Write)","input":\{(?:(?!"file_path"|\{"type":"(?:assistant|user|system|result)")[^\n])*"file_path":"[^"]*/(?:src/math|test)\.js"(?:(?!\{"type":"(?:assistant|user|system|result)")[^\n])*"parent_tool_use_id":null'
---
The main session itself (parent_tool_use_id null) edited src/math.js or test.js. Trace-based because tool_used also counts subagent calls.
