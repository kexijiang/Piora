// Render production surfaces with local room events, a fixed model list and no desktop bridge.
export const workspaceFixture = `
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "@/hooks/useI18n";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { getSidebarMaxWidth, observePanelMode, SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH, CHAT_MIN_WIDTH_WITH_RIGHT_PANEL, WORKSPACE_MIN_WIDTH } from "@/lib/panel-layout";
import { ChatInput } from "@/components/ChatInput";
import { ReplySuggestionBar } from "@/components/ReplySuggestionBar";
import { RoomSidebarSection } from "@/components/RoomSidebarSection";
import { RoomWorkspace } from "@/components/RoomWorkspace";
import { ExtensionDialog } from "@/components/ExtensionUi";
import { BrowserPanel } from "@/components/workspace/BrowserPanel";
import { createRoomChatProfile } from "@/lib/team-agent-templates";
import styles from "@/components/RoomSidebarSection.module.css";
import suggestions from "@/components/ReplySuggestionBar.module.css";

const noop = () => {};
const room = {
  id: "11111111-1111-4111-8111-111111111111", name: "文档工作组", projectRoot: "F:/fixture",
  workspace: { mode: "managed", path: "F:/fixture", label: "共享" },
  coordination: { mode: "manual", coordinatorMemberId: "m0", maxConcurrency: 1, leaseDurationMs: 60000 },
  members: ["知夏","林川","小满"].map((name,i) => ({ memberId:"m"+i,
    profile:createRoomChatProfile({name,role:["planner","worker","reviewer"][i]}),
    binding:{ sessionId:"session"+i, status:"ready", cwd:"F:/fixture" } })),
};
const snapshot = {type:"snapshot", room, messages:[], tasks:[], artifacts:[], runs:[], submissions:[], audit:[]};
window.EventSource = class {
  constructor() {
    setTimeout(() => { this.onopen?.(); this.onmessage?.({data:JSON.stringify(snapshot)}); }, 0);
  }
  addEventListener() {}
  close() {}
};
const modelList = Array.from({length:18}, (_,i) => ({
  provider:"local-example", id:"local-"+i, name:"Research assistant with a long model name "+(i+1)
}));
window.fetch = async url => {
  const path = new URL(url, location.href).pathname;
  if (path === "/api/rooms") return Response.json({rooms:location.pathname === "/empty" ? [] : [
    {...room,name:room.name+" / "+"requirements-".repeat(8),updatedAt:1}
  ]});
  if (path.startsWith("/api/rooms/")) return Response.json(snapshot);
  if (path === "/api/models") return Response.json({modelList});
  if (path === "/api/browser") return Response.json({tabs:[],activeTabIndex:-1,url:"about:blank"});
  return Response.json({sessions:[],identities:[],commands:[],enabled:false});
};
window.classes = {...styles, options:suggestions.options};
const options = ["按计划继续","先确认修改范围","生成验收文档","稍后再处理"].map((label,i) =>
  ({id:"o"+i,label,insertText:label,evidence:label,recommended:false}));
function Layout(){
  const [panels, setPanels] = useState({left:false,right:false});
  const widthRef = useRef(SIDEBAR_DEFAULT_WIDTH);
  const getMaxWidth = useCallback(() => getSidebarMaxWidth({
    viewportWidth: window.innerWidth, rightPanelOpen:panels.right, rightPanelWidth:560,
  }),[panels.right]);
  const sidebar = useResizablePanel({
    ariaLabel:"Resize sidebar", cssVariable:"--sidebar-width", defaultWidth:SIDEBAR_DEFAULT_WIDTH,
    getMaxWidth, growthDirection:"right", minWidth:SIDEBAR_MIN_WIDTH,
    maxWidth:SIDEBAR_MAX_WIDTH, storageKey:"pi-sidebar-width", widthRef,
  });
  const [overlay, setOverlay] = useState(false);
  useEffect(() => observePanelMode(window, setOverlay), []);
  window.showPanels = setPanels;
  if (location.pathname === "/room") return <RoomWorkspace initialRoom={room} onRoomDeleted={noop} onOpenBrowser={noop}/>;
  return <div className="app-shell" style={{display:"flex",height:"100dvh",overflow:"hidden",position:"relative",
    "--workspace-min-width": (panels.right && !overlay ? CHAT_MIN_WIDTH_WITH_RIGHT_PANEL : WORKSPACE_MIN_WIDTH)+"px",
    "--right-panel-width": "560px" }}>
    <aside ref={sidebar.panelRef} className={"sidebar-container sidebar-"+(panels.left?"open":"closed")}
      style={{zIndex:20,flexShrink:0,"--sidebar-width":sidebar.width+"px"}}>
      <div style={{height:"100%",background:"var(--bg-panel)",padding:12}}>
        <RoomSidebarSection sessions={[]} selectedSessionId={null} selectedRoomId={null}
          activeProjectRoot="F:/fixture" onSelectSession={noop} onSelectRoom={noop}/>
      </div>
    </aside>
    {panels.left && <div className="panel-resize-handle sidebar-resize-handle" {...sidebar.separatorProps}/>}
    <main className="workspace-main" style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",position:"relative"}}>
      <div style={{flex:1,minHeight:0,padding:22}}>已整理文档目录，下一步可以生成验收文档。</div>
      <div id="choices" style={{paddingInline:16}}>
        <ReplySuggestionBar draft={{value:"",spans:[]}} sourceKey="s" onChange={noop}
          result={{groups:[{id:"g",selectionMode:"multiple",title:"下一步",options}]}}/>
      </div>
      <ChatInput onSend={noop} onAbort={noop} variant="conversation" isStreaming={false}
        model={{provider:modelList[0].provider,modelId:modelList[0].id}} modelList={modelList}
        onModelChange={noop} onThinkingLevelChange={noop} />
      {location.pathname === "/approve" && <ExtensionDialog onRespond={noop}
        request={{id:"approval",method:"confirm",title:"查看文件",toolApproval:true,
          message:"读取文件 "+("workspace/documents/"+"layout-".repeat(16)+".md ").repeat(6)}}/>}
    </main>
    <aside className={"right-panel-container right-panel-"+(panels.right?"open":"closed")}>
      <div style={{height:"100%",background:"var(--bg)"}}>
        <BrowserPanel active={panels.right} maximized={false} sessionId="layout"/>
      </div>
    </aside>
  </div>;
}
createRoot(document.getElementById("root")).render(<I18nProvider><Layout/></I18nProvider>);
`;
