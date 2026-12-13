import path from 'node:path';
import { BrowserWindow, screen } from 'electron';
import type { AppContext } from '../app-context';

const BALL_SIZE = { width: 58, height: 58 };
const PANEL_SIZE = { width: 380, height: 540 };

const ASSISTANT_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>自动化助手</title>
<style>
:root{color-scheme:light;--ink:#1d2638;--muted:#647089;--line:#dce2ec;--surface:#fff;--primary:#3958d6;--primary-hover:#2f48b5}
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;font-family:"Microsoft YaHei",system-ui,sans-serif;color:var(--ink);background:transparent}
button,textarea{font:inherit}.ball{width:58px;height:58px;border:0;border-radius:50%;display:grid;place-items:center;background:var(--primary);color:#fff;box-shadow:0 10px 24px #203a8b44;cursor:pointer}.ball:hover{background:var(--primary-hover)}.ball:focus-visible{outline:3px solid #91a3ff;outline-offset:3px}
.ball svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.panel{display:none;width:380px;height:540px;padding:18px;border:1px solid var(--line);border-radius:14px;background:var(--surface);box-shadow:0 16px 42px #18233b38}.panel.open{display:block}.panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.panel-head h1{margin:0;font-size:18px}.close{width:30px;height:30px;border:0;border-radius:50%;background:#f1f4f8;color:var(--muted);cursor:pointer}.intro{margin:8px 0 18px;color:var(--muted);font-size:13px;line-height:1.5}label{display:block;margin-bottom:7px;font-size:13px;font-weight:600}textarea{display:block;width:100%;min-height:116px;resize:vertical;padding:11px 12px;border:1px solid var(--line);border-radius:8px;color:var(--ink);outline:none}textarea:focus{border-color:var(--primary);box-shadow:0 0 0 3px #3958d622}.actions{display:flex;justify-content:flex-end;margin-top:10px}.action{border:0;border-radius:7px;padding:9px 14px;background:var(--primary);color:#fff;cursor:pointer}.action:disabled{opacity:.5;cursor:default}.action.stop{background:#fff;color:#b33b45;border:1px solid #e2b2b7}.log{height:255px;margin-top:16px;padding-top:10px;border-top:1px solid var(--line);overflow:auto;font-size:13px;line-height:1.45}.log p{margin:0 0 9px;overflow-wrap:anywhere}.busy{color:var(--muted)}
</style>
<style>.log{height:190px}.ball{cursor:grab;touch-action:none;user-select:none}.ball:active{cursor:grabbing}</style>
</head>
<body>
<button class="ball" id="ball" aria-label="打开自动化助手">
<svg viewBox="0 0 24 24"><rect x="4.5" y="8" width="15" height="11.5" rx="3"></rect><path d="M12 4v4M9.2 13.2h.01M14.8 13.2h.01M9.5 16.5h5"></path></svg>
</button>
<section class="panel" id="panel" aria-label="自动化助手">
<div class="panel-head"><h1>自动化助手</h1><button class="close" id="close" aria-label="收起">×</button></div>
<p class="intro">当前操作对象：<strong id="context">正在识别…</strong><br>操作时会将页面内容和要求发送给内容模型。提交订单、支付和发布需要手动完成。</p>
<label for="task">操作要求</label>
<textarea id="task" placeholder="例如：查找指定商品并填写信息"></textarea>
<div class="actions"><button class="action" id="run">开始操作</button></div>
<div class="log" id="log" aria-live="polite"></div>
</section>
<script>
const ball=document.getElementById('ball'),panel=document.getElementById('panel'),close=document.getElementById('close'),task=document.getElementById('task'),run=document.getElementById('run'),log=document.getElementById('log'),context=document.getElementById('context');
let running=false,stopped=false,history=[];
function add(text){const p=document.createElement('p');p.textContent=text;log.appendChild(p);log.scrollTop=log.scrollHeight}
function setOpen(open){ball.style.display=open?'none':'grid';panel.classList.toggle('open',open);if(open)task.focus()}
async function toggle(){const open=await window.sydney.toggleRichdeepAssistant();setOpen(open);if(open)context.textContent=await window.sydney.getAssistantContext()}
let drag=null,suppressClick=false;
ball.addEventListener('pointerdown',event=>{if(event.button!==0)return;drag={id:event.pointerId,x:event.screenX,y:event.screenY,moved:false};suppressClick=false;ball.setPointerCapture(event.pointerId);void window.sydney.dragRichdeepAssistant('start')});
ball.addEventListener('pointermove',event=>{if(!drag||drag.id!==event.pointerId)return;if(!drag.moved&&Math.hypot(event.screenX-drag.x,event.screenY-drag.y)<4)return;drag.moved=true;suppressClick=true;void window.sydney.dragRichdeepAssistant('move')});
function endDrag(event){if(!drag||drag.id!==event.pointerId)return;void window.sydney.dragRichdeepAssistant('end');drag=null;if(ball.hasPointerCapture(event.pointerId))ball.releasePointerCapture(event.pointerId)}
ball.addEventListener('pointerup',endDrag);
ball.addEventListener('pointercancel',event=>{suppressClick=true;endDrag(event)});
ball.addEventListener('lostpointercapture',endDrag);
ball.addEventListener('click',event=>{if(!suppressClick||event.detail===0)void toggle()});
close.addEventListener('click',async()=>{if(running){stopped=true;await window.sydney.stopAssistant();add('已停止')}await toggle()});
run.addEventListener('click',async()=>{if(running){stopped=true;await window.sydney.stopAssistant();add('已停止');return}const instruction=task.value.trim();if(!instruction)return;running=true;stopped=false;history=[];log.textContent='';run.textContent='停止';run.classList.add('stop');task.disabled=true;try{context.textContent=await window.sydney.getAssistantContext();for(let i=0;i<30&&!stopped;i++){const result=await window.sydney.assistantStep(instruction,history);if(stopped)break;history.push(result.message);add(result.message);if(result.done)break;await new Promise(r=>setTimeout(r,150))}}catch(error){if(!stopped)add(error instanceof Error?error.message:String(error))}finally{running=false;run.textContent='开始操作';run.classList.remove('stop');task.disabled=false}});
</script>
</body>
</html>`;

export class RichdeepAssistantWindow {
  private window: BrowserWindow | null = null;
  private expanded = false;
  private ballPosition: { x: number; y: number } | null = null;
  private dragStart: { cursor: { x: number; y: number }; position: { x: number; y: number } } | null = null;

  constructor(private readonly ctx: AppContext) {}

  async show(): Promise<void> {
    const win = this.ensureWindow();
    this.setBounds(this.expanded ? PANEL_SIZE : BALL_SIZE);
    if (!win.isVisible()) win.showInactive();
  }

  hide(): void {
    this.dragStart = null;
    if (this.window && !this.window.isDestroyed()) this.window.hide();
    this.expanded = false;
  }

  toggle(): boolean {
    this.expanded = !this.expanded;
    this.setBounds(this.expanded ? PANEL_SIZE : BALL_SIZE);
    return this.expanded;
  }

  drag(phase: 'start' | 'move' | 'end'): void {
    if (phase === 'end') { this.dragStart = null; return; }
    if (this.expanded || !this.window || this.window.isDestroyed()) return;
    if (phase === 'start') {
      this.setBounds(BALL_SIZE);
      this.dragStart = { cursor: screen.getCursorScreenPoint(), position: { ...this.ballPosition! } };
    } else if (phase === 'move' && this.dragStart) {
      const cursor = screen.getCursorScreenPoint();
      this.ballPosition = {
        x: this.dragStart.position.x + cursor.x - this.dragStart.cursor.x,
        y: this.dragStart.position.y + cursor.y - this.dragStart.cursor.y
      };
      this.setBounds(BALL_SIZE);
    }
  }

  dispose(): void {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = null;
  }

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const win = new BrowserWindow({
      width: BALL_SIZE.width, height: BALL_SIZE.height, show: false, frame: false,
      transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: false,
      parent: this.ctx.window() ?? undefined,
      webPreferences: { preload: path.join(__dirname, '../preload/preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false }
    });
    win.on('closed', () => { if (this.window === win) { this.window = null; this.dragStart = null; } });
    const parent = this.ctx.window();
    parent?.on('move', this.reposition);
    parent?.on('resize', this.reposition);
    parent?.on('maximize', this.reposition);
    parent?.on('unmaximize', this.reposition);
    win.on('closed', () => {
      parent?.removeListener('move', this.reposition);
      parent?.removeListener('resize', this.reposition);
      parent?.removeListener('maximize', this.reposition);
      parent?.removeListener('unmaximize', this.reposition);
    });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(ASSISTANT_HTML)}`);
    this.window = win;
    return win;
  }

  private setBounds(size: { width: number; height: number }): void {
    const win = this.window;
    const parent = this.ctx.window();
    if (!win || win.isDestroyed()) return;
    const area = parent && !parent.isDestroyed() ? parent.getContentBounds() : screen.getPrimaryDisplay().workArea;
    const position = this.ballPosition ?? { x: area.width - BALL_SIZE.width - 24, y: area.height - BALL_SIZE.height - 28 };
    this.ballPosition = {
      x: Math.max(0, Math.min(position.x, area.width - BALL_SIZE.width)),
      y: Math.max(0, Math.min(position.y, area.height - BALL_SIZE.height))
    };
    const x = area.x + Math.max(0, Math.min(this.ballPosition.x + BALL_SIZE.width - size.width, area.width - size.width));
    const y = area.y + Math.max(0, Math.min(this.ballPosition.y + BALL_SIZE.height - size.height, area.height - size.height));
    win.setBounds({ x, y, width: size.width, height: size.height });
  }

  private readonly reposition = () => {
    if (!this.window || this.window.isDestroyed()) return;
    this.setBounds(this.expanded ? PANEL_SIZE : BALL_SIZE);
  };
}
