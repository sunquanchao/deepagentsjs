
这是 子图流式（Subgraph Streaming）最小示例，演示 deepagents 的一个核心能力：主代理和子代理的事件都能通过同一个流拿到。

代码逻辑只有三步：

1. 创建代理：createDeepAgent 建一个主代理（系统提示 "helpful research assistant"），并声明一个子代理 researcher（"thorough researcher"）。不传任何自定义工具——继承内置的文件系统工具和 task 委派工具。
2. 发起任务：发一条消息 "Research quantum computing advances"，主代理大概率会把任务委派给 researcher 子代理。
3. 消费流：agent.stream(..., { streamMode: "updates", subgraphs: true }) —— 关键参数 subgraphs: true 让子代理（子图）的中间事件也冒泡到同一个流。每个事件根据 namespace 是否为空判断来源：
   - namespace 为空 → [main agent] 主代理的状态更新
   - namespace 非空 → [subagent: researcher] 子代理的状态更新
   - 然后打印 chunk 内容（该步的状态 diff，含模型输出、工具调用等）

演示价值：普通 invoke 只返回最终结果；这个模式让你能实时看到 agent 树内部每一步发生了什么——做进度 UI、日志、调试 agent 行为都靠它。运行预期输出是交替出现的 [main agent] 和 [subagent: researcher] 事件块。
