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
html=(src/'center.html').read_text().replace('/*SCRIPT*/',(src/'center.js').read_text().replace('/*CHART*/',(src/'plot.js').read_text()))
page=page[:start].replace('Main_RouteStatus_Content','GS7_Center')+html+page[end:]
page=page.replace('<#1075#> - <#619#>','GS7 · 软件中心').replace('action="apply.cgi"','onsubmit="return false"')
assert 'nvram_dump' not in page and 'apply.cgi' not in page and 'GS7_Center</title>' not in page
assert "['路由表','Main_RouteStatus_Content']" in page
(www/'GS7_Center.asp').write_text(page)
