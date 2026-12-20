from pathlib import Path
import sys
www=Path(sys.argv[1])
src=Path(__file__).parent
import shutil
shutil.copytree(src/'icons',www/'images/gs7-center')
menu=www/'require/modules/menuTree.js'
s=menu.read_text()
anchor=s.index('index: "menu_Setting"')
pos=s.rindex('{\nmenuName:',0,anchor)
assert s.count('index: "menu_Setting"')==1 and 'GS7_Center.asp' not in s
entry="""{
menuName: "软件中心",
index: "menu_GS7Center",
tab: [
{url: "GS7_Center.asp", tabName: "__HIDE__"},
{url: "NULL", tabName: "__INHERIT__"}
]
},
"""
menu.write_text(s[:pos]+entry+s[pos:])
with (www/'index_style.css').open('a') as css:
    css.write("""
#GS7_Center_menu .menu_GS7Center{background:none!important;display:grid;place-items:center}
.menu_GS7Center:before{content:"";width:7px;height:7px;background:currentColor;box-shadow:9px 0,0 9px,9px 9px;transform:translate(-4px,-4px);border-radius:1px}
""")
page=(www/'Main_RouteStatus_Content.asp').read_text()
start=page.index('<div class="formfonttitle">')
end=page.index('</td>',start)
html=(src/'center.html').read_text().replace('/*SCRIPT*/',(src/'center.js').read_text().replace('/*BUNDLE*/',(src/'bundle.js').read_text()).replace('/*BACKUP*/',(src/'backup.js').read_text()).replace('/*FILTER*/',(src/'filter.js').read_text()).replace('/*SMART*/',(src/'smart.js').read_text()).replace('/*SPACE*/',(src/'space.js').read_text()).replace('/*SPEED*/',(src/'speed.js').read_text()).replace('/*TRAFFIC*/',(src/'traffic.js').read_text()).replace('/*CHART*/',(src/'plot.js').read_text()))
page=page[:start].replace('Main_RouteStatus_Content','GS7_Center')+html+page[end:]
page=page.replace('<#1075#> - <#619#>','GS7 · 软件中心').replace('action="apply.cgi"','onsubmit="return false"')
# Keep desktop layout and the native menu renderer. Only the center page receives
# this viewport and toolbar. The original state.js may render menus after onload.
if '<head>' in page:
    assert page.count('<div id="TopBanner">')==1 and page.count('<div id="mainMenu">')==1
    page=page.replace('<head>', """<head>
<meta name="viewport" content="width=device-width, initial-scale=1" />""",1)
    shell="""
<style>
#gsMobile{display:none}
@media (max-width:1013px){
 body.bg{margin:0;min-width:0}
 #gsMobile{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:4px 8px;background:#10121f;border-bottom:1px solid #303947}
 #gsMobile button{min-height:44px;padding:6px 10px;color:#edf1fa;background:none;border:0;font:14px system-ui,sans-serif;cursor:pointer}
 #gsMobile button[aria-expanded=true]{color:#ff7189}
 #gsMobile strong{font:700 14px system-ui,sans-serif;color:#edf1fa}
 #TopBanner,#footer{position:relative;overflow:auto;max-width:100%}
 #TopBanner:not(.gsExpanded),#mainMenu:not(.gsExpanded),#tabMenu:empty{display:none}
 #mainMenu{max-height:60vh;overflow:auto;background:#10121f}
 #mainMenu>div{margin-top:0!important}
 #mainMenu .menu,#mainMenu .menu_Split{width:100%;box-sizing:border-box;padding-inline:10px}
 #mainMenu .menuClicked{background:#94112d}
 #mainMenu .menu_Desc{word-break:normal;overflow-wrap:anywhere}
 #tabMenu{width:auto;overflow:auto}
 table.content,table.content>tbody,table.content>tbody>tr,table.content>tbody>tr>td{
  display:block;box-sizing:border-box;width:100%;padding:0;margin:0
 }
 table.content>tbody>tr>td:first-child,table.content>tbody>tr>td:last-child,
 #FormTitle>tbody>tr>td>div:first-child{display:none}
 table.content>tbody>tr>td>table,#FormTitle{float:none;width:100%;table-layout:fixed;height:auto!important}
 #FormTitle>tbody>tr>td{padding:0}
}
</style>
<div id="gsMobile">
<button type="button" aria-expanded="false" aria-controls="mainMenu">☰ 路由菜单</button>
<strong>GS7</strong>
<button type="button" aria-expanded="false" aria-controls="TopBanner">状态栏</button>
<button type="button" onclick="logout()">退出登录</button>
</div>
<script>
(function(){
 const bar=document.getElementById('gsMobile');
 const toggles=bar.querySelectorAll('[aria-controls]');
 function expand(selected){
  for(const button of toggles){
   button.setAttribute('aria-expanded',String(button===selected));
   document.getElementById(button.getAttribute('aria-controls')).classList.toggle('gsExpanded',button===selected);
  }
 }
 for(const button of toggles)button.onclick=()=>expand(button.getAttribute('aria-expanded')==='true'?null:button);
 document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&!document.querySelector('dialog[open]')){
   const current=bar.querySelector('[aria-expanded=true]');
   if(current){expand(null);current.focus()}
  }
 });
})();
</script>
"""
    page=page.replace('<div id="TopBanner">',shell+'<div id="TopBanner">',1)
assert 'nvram_dump' not in page and 'apply.cgi' not in page and 'GS7_Center</title>' not in page
assert "['路由表','Main_RouteStatus_Content']" in page
(www/'GS7_Center.asp').write_text(page)
