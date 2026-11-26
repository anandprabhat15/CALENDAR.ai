import { useState } from "react";
import ChatPanel from "./ChatPanel";
import { SparkleIcon } from "./Icons";
import InsightsPanel from "./InsightsPanel";

interface Props {
  calendarVersion: number;
  onCalendarChange: () => void;
}

// The right-hand pane: the assistant and the week's insights, as two tabs. Both stay mounted,
// so switching tabs never loses the conversation.
export default function AssistantPane({ calendarVersion, onCalendarChange }: Props) {
  const [tab, setTab] = useState<"assistant" | "insights">("assistant");
  // A question handed over from the insights tab; the id makes repeats count as new requests.
  const [ask, setAsk] = useState<{ text: string; id: number } | null>(null);

  return (
    <div className="pane">
      <div className="pane-header">
        <span className="chat-mark">
          <SparkleIcon size={16} />
        </span>
        <div className="pane-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "assistant"} className={tab === "assistant" ? "active" : ""} onClick={() => setTab("assistant")}>
            Assistant
          </button>
          <button type="button" role="tab" aria-selected={tab === "insights"} className={tab === "insights" ? "active" : ""} onClick={() => setTab("insights")}>
            Insights
          </button>
        </div>
        <span className="chat-sub">Gemini</span>
      </div>
      <div className="pane-body" hidden={tab !== "assistant"}>
        <ChatPanel calendarVersion={calendarVersion} onCalendarChange={onCalendarChange} ask={ask} />
      </div>
      <div className="pane-body" hidden={tab !== "insights"}>
        <InsightsPanel
          calendarVersion={calendarVersion}
          onAsk={(text) => {
            setTab("assistant");
            setAsk({ text, id: Date.now() });
          }}
        />
      </div>
    </div>
  );
}
