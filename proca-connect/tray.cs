// PROCA MCP · Copyright (C) 2026 PROCA · https://procaed.com · SPDX-License-Identifier: AGPL-3.0-only
// Icono de PROCA Connect en la bandeja de Windows. Uso: ConnectTray.exe <pid del servidor> <dirección del panel>
// El menú sale de /bandeja (una línea por módulo: id, tabulador, nombre): no nombra ningún módulo aquí.
// Se compila al instalar con el compilador de .NET Framework que trae Windows (C# 5).
using System;
using System.Diagnostics;
using System.Drawing;
using System.Net;
using System.Text;
using System.Windows.Forms;

class Bandeja {
  static string url;
  static Process servidor;

  static void Abrir(string ruta) { Process.Start(url + ruta); }

  static void Llenar(ContextMenuStrip menu) {
    menu.Items.Clear();
    menu.Items.Add("PROCA Connect", null, (s, e) => Abrir("/"));
    menu.Items.Add(new ToolStripSeparator());
    try {
      using (var web = new WebClient { Encoding = Encoding.UTF8, Proxy = null }) {
        foreach (var linea in web.DownloadString(url + "/bandeja").Split('\n')) {
          var p = linea.Trim().Split('\t');
          if (p.Length < 2) continue;
          string id = p[0];
          menu.Items.Add(p[1], null, (s, e) => Abrir("/abrir/" + id));
        }
      }
    } catch (Exception) {
      menu.Items.Add("Connect no responde").Enabled = false;
    }
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add("Salir", null, (s, e) => {
      var r = MessageBox.Show("Guarda tus cambios antes de cerrar. ¿Detener Connect y los módulos abiertos?", "PROCA Connect", MessageBoxButtons.YesNo);
      if (r != DialogResult.Yes) return;
      if (!servidor.HasExited) servidor.Kill();   // los módulos mueren con él (objeto de trabajo)
      Application.Exit();
    });
  }

  [STAThread] static void Main(string[] args) {
    if (args.Length < 2) return;
    Application.EnableVisualStyles();
    servidor = Process.GetProcessById(int.Parse(args[0]));
    url = args[1];
    var menu = new ContextMenuStrip();
    menu.Opening += (s, e) => { Llenar(menu); e.Cancel = false; };
    Llenar(menu);
    using (var icono = new NotifyIcon { Icon = SystemIcons.Application, Text = "PROCA Connect", ContextMenuStrip = menu, Visible = true }) {
      icono.DoubleClick += (s, e) => Abrir("/");
      var reloj = new Timer { Interval = 3000 };
      reloj.Tick += (s, e) => { if (servidor.HasExited) Application.Exit(); };
      reloj.Start();
      Application.Run();
      icono.Visible = false;
    }
  }
}
