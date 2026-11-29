import {sceneItem} from "../menu";
import {expect,test} from "@playwright/test";

for(const theme of ["light","dark","blue"])test(`互传分区与键盘切换适配340×320 ${theme}`,async({page},info)=>{
  await page.setViewportSize({width:340,height:320});
  await page.addInitScript(theme=>localStorage.setItem("ningmao-theme",theme),theme);
  await page.goto("/tests/harness.html");
  await page.getByRole("button",{name:"更多操作",exact:true}).click();
  await (await sceneItem(page,"文件互传")).click();
  const panel=page.getByRole("dialog",{name:"文件互传",exact:true});
  const receive=panel.getByRole("tab",{name:"接收文件",exact:true});
  await receive.focus();await page.keyboard.press("ArrowLeft");
  await expect(panel.getByRole("tab",{name:"发送文件",exact:true})).toHaveAttribute("aria-selected","true");
  await expect(panel.getByRole("tabpanel")).toContainText("先在文件架选择文件");
  await expect(panel.getByRole("button",{name:"返回文件架选文件",exact:true})).toBeInViewport();
  await expect(panel.getByRole("button",{name:"发送文件",exact:true})).toHaveCount(0);
  await expect(panel.getByLabel("粘贴对方的连接信息",{exact:true})).toHaveCount(0);
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(await panel.getByRole("tabpanel").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await expect(panel).toBeInViewport({ratio:1});
  await page.screenshot({path:info.outputPath(`transfer-${theme}.png`),animations:"disabled"});
  await panel.getByRole("tab",{name:"发送文件",exact:true}).focus();await page.keyboard.press("ArrowRight");
  await expect(receive).toHaveAttribute("aria-selected","true");
  await expect(panel.getByRole("button",{name:"开启接收",exact:true})).toBeDisabled();
  expect(await page.evaluate(()=>window.transferHarness.calls())).toEqual([]);
});

test("原生互传适配器按后端命令传递ID与地址",async({page})=>{
  await page.goto("/tests/harness.html");
  expect(await page.evaluate(()=>window.verifyTransferIPC())).toEqual([
    {command:"transfer_receive",args:{shelfId:3,bindAddress:"127.0.0.1:0"}},
    {command:"transfer_decide",args:{id:"synthetic-batch",accept:false}},
    {command:"transfer_send",args:{shelfId:1,ids:[1,2],address:"127.0.0.1:53317",fingerprint:"a".repeat(64)}},
    {command:"transfer_cancel_send",args:{}},
  ]);
});

test("文件互传默认关闭，显式开启并确认接收才提交",async({page},info)=>{
  await page.setViewportSize({width:340,height:320});
  await page.context().grantPermissions(["clipboard-read","clipboard-write"]);
  await page.addInitScript(()=>{
    const state=JSON.parse(localStorage.getItem("test-state")||"null")??{shelves:[{id:1,name:"灵感收集",kind:"persistent",root:null,available:true},{id:2,name:"本次中转",kind:"session",root:null,available:true}],items:[{id:1,name:"Alpha.txt",shelf_id:1,path:"SYNTHETIC/Alpha.txt",kind:"txt",bytes:200,modified:1,status:"normal",tags:[]},{id:2,name:"中文 文件.txt",shelf_id:1,path:"SYNTHETIC/中文 文件.txt",kind:"txt",bytes:200,modified:1,status:"normal",tags:[]},{id:3,name:"Gamma.txt",shelf_id:1,path:"SYNTHETIC/Gamma.txt",kind:"txt",bytes:200,modified:1,status:"normal",tags:[]}],jobs:[]};
    state.shelves.push({id:3,name:"合成接收目录",kind:"bound",root:"SYNTHETIC/receive",available:true});localStorage.setItem("test-state",JSON.stringify(state));
  });
  await page.goto("/tests/harness.html");
  await page.getByRole("button",{name:"更多操作",exact:true}).click();
  await expect((await sceneItem(page,"文件互传"))).toBeVisible({timeout:1000});
  await (await sceneItem(page,"文件互传")).click();
  const panel=page.getByRole("dialog",{name:"文件互传",exact:true});
  expect(await page.evaluate(()=>window.transferHarness.calls())).toEqual([]);
  await panel.getByLabel("接收文件架").selectOption("3");
  await panel.getByText("手动指定网络地址（通常无需填写）",{exact:true}).click();
  await panel.getByLabel("本机监听地址").fill("127.0.0.1:0");
  await panel.getByRole("button",{name:"开启接收",exact:true}).click();
  await expect(panel.getByLabel("本机地址")).toHaveValue("127.0.0.1:53317");
  await panel.getByText("地址与证书信息",{exact:true}).click();
  await panel.getByRole("button",{name:"复制地址"}).click();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe("127.0.0.1:53317");
  await panel.getByRole("button",{name:"复制指纹"}).click();
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe("a".repeat(64));
  await panel.getByRole("button",{name:"关闭文件互传",exact:true}).click();
  await page.evaluate(()=>window.transferHarness.pending("synthetic-batch",16));
  const request=panel.getByRole("region",{name:"待确认接收",exact:true});
  await expect(request).toContainText("合成发送端");
  await expect(request).toContainText("中文 文件.txt");
  await expect(request.getByText("672 B",{exact:true})).toBeVisible();
  await expect(request.getByText("合成接收目录",{exact:true})).toBeInViewport({ratio:1});
  const accept=panel.getByRole("button",{name:"接受文件",exact:true});
  const refuse=panel.getByRole("button",{name:"拒绝接收",exact:true});
  await expect(accept).toBeInViewport({ratio:1});
  await expect(refuse).toBeInViewport({ratio:1});
  await page.screenshot({path:info.outputPath("receive-request-340.png"),animations:"disabled"});
  await request.getByRole("listitem").last().scrollIntoViewIfNeeded();
  await expect(request.getByText("合成附件 15.txt",{exact:true})).toBeInViewport({ratio:1});
  await expect(accept).toBeInViewport({ratio:1});
  await expect(refuse).toBeInViewport({ratio:1});
  expect(await page.evaluate(()=>window.transferHarness.calls())).toEqual(["receive:3:127.0.0.1:0"]);
  await refuse.press("Enter");
  await expect(panel.getByText("已拒绝接收",{exact:true})).toBeVisible();
  await page.evaluate(()=>window.transferHarness.pending("real-retry"));
  await accept.press("Enter");
  await expect(panel.getByText("已同意接收",{exact:true})).toBeVisible();
  await expect(panel.getByText("接收完成",{exact:true})).toHaveCount(0);
  await panel.getByRole("button",{name:"查看任务记录",exact:true}).press("Enter");
  await expect(page.getByRole("dialog",{name:"任务记录",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>window.transferHarness.calls())).toEqual(["receive:3:127.0.0.1:0","decide:synthetic-batch:false","decide:real-retry:true"]);
});

test("选中项发送使用固定ID，进度与取消等待以真实终态为准",async({page})=>{
  await page.goto("/tests/harness.html");
  await page.getByRole("button",{name:"选择 Alpha.txt",exact:true}).click();
  await page.getByRole("button",{name:"选择 中文 文件.txt",exact:true}).click({modifiers:["Control"]});
  await page.getByRole("button",{name:"发送到设备",exact:true}).click();
  const panel=page.getByRole("dialog",{name:"文件互传",exact:true});
  await panel.getByText("手动连接 / 查看设备信息",{exact:true}).click();
  await panel.getByLabel("接收方地址").fill("127.0.0.1:53317");
  await panel.getByLabel("证书指纹").fill("a".repeat(64));
  await panel.getByRole("button",{name:"发送文件",exact:true}).click();
  await page.evaluate(()=>window.transferHarness.progress({job_id:17,phase:"sending",file_index:1,file_count:2,file_bytes:64,file_total:100,bytes:164,total:200}));
  await expect(panel.getByRole("status")).toContainText("164 B / 200 B");
  await panel.getByRole("button",{name:"取消发送",exact:true}).click();
  await expect(panel.getByRole("status")).toContainText("正在取消");
  await expect(panel).not.toContainText("发送完成");
  await page.evaluate(()=>window.transferHarness.finish("cancelled"));
  await expect(panel.getByRole("status")).toContainText("已取消");
  expect(await page.evaluate(()=>window.transferHarness.calls())).toEqual([`send:1:1,2:127.0.0.1:53317:${"a".repeat(64)}`,"cancel-send"]);
});

test("中断后仅重试未发送的文件，保留已完成及待核对的结果", async ({page}) => {
  await page.goto("/tests/harness.html");
  await page.getByRole("button", {name:"选择 Alpha.txt",exact:true}).click();
  await page.getByRole("button", {name:"选择 中文 文件.txt",exact:true}).click({modifiers:["Control"]});
  await page.getByRole("button", {name:"选择 Gamma.txt",exact:true}).click({modifiers:["Control"]});
  await page.getByRole("button",{name:"发送到设备",exact:true}).click();
  const panel = page.getByRole("dialog", {name:"文件互传",exact:true});
  const fingerprint = "a".repeat(64);
  await panel.getByLabel("粘贴对方的连接信息").fill(`ningmao://receive?address=127.0.0.1%3A53317&fingerprint=${fingerprint}`);
  await panel.getByRole("button", {name:"发送文件",exact:true}).click();
  await page.evaluate(() => window.transferHarness.finish("interrupted", [
    {index:0,status:"completed",bytes:200},
    {index:1,status:"unconfirmed",bytes:200},
    {index:2,status:"not_sent",bytes:0},
  ]));
  await expect(panel.getByText("中文 文件.txt 接收结果未确认", {exact:true})).toBeVisible();
  await expect(panel.getByRole("button", {name:"发送文件",exact:true})).toHaveCount(0);
  await panel.getByRole("button", {name:"重试未送达文件（1）",exact:true}).click();
  expect(await page.evaluate(() => window.transferHarness.calls())).toEqual([
    `send:1:1,2,3:127.0.0.1:53317:${fingerprint}`,
    `send:1:3:127.0.0.1:53317:${fingerprint}`,
  ]);
  await page.evaluate(() => window.transferHarness.finish("completed", [{index:0,status:"completed",bytes:200}]));
  await expect(panel.getByText("Gamma.txt 已完成", {exact:true})).toBeVisible();
  await expect(panel.getByText("中文 文件.txt 接收结果未确认", {exact:true})).toBeVisible();
  await expect(panel.getByRole("button", {name:"重试未送达文件（1）",exact:true})).toHaveCount(0);
});
