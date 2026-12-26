// Installs FictionWriter for the current user. It needs no administrator rights and uses no network.
// Options for tests and for people who prefer them: /S (no window), /D=<folder>, /NoShortcuts, /NoRegister, /Desktop.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("FictionWriter Setup")]
[assembly: AssemblyProduct("FictionWriter")]
[assembly: AssemblyCompany("The FictionWriter Project")]
[assembly: AssemblyCopyright("Copyright 2026 The FictionWriter Project - A Project under Brain Itch Studios")]
[assembly: AssemblyVersion("0.1.0.0")]
[assembly: AssemblyFileVersion("0.1.0.0")]
[assembly: AssemblyInformationalVersion("0.1.0-beta.3")]

static class Setup
{
    const string Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\FictionWriter";

    [STAThread]
    static int Main(string[] args)
    {
        string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "FictionWriter");
        bool silent = false, links = true, register = true, desktop = false;
        foreach (string a in args)
        {
            if (a == "/S") silent = true; else if (a == "/NoShortcuts") links = false; else if (a == "/NoRegister") register = false; else if (a == "/Desktop") desktop = true;
            else if (a.StartsWith("/D=")) dir = a.Substring(3).Trim('"');
        }
        if (silent) { try { Install(dir, links, desktop, register, null); return 0; } catch (Exception e) { Console.Error.WriteLine(e.Message); return 1; } }
        Application.EnableVisualStyles();
        Application.Run(new Window(dir));
        return Window.Code;
    }

    public static string PayloadVersion()
    {
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")) using (var z = new ZipArchive(s, ZipArchiveMode.Read)) using (var r = new StreamReader(z.GetEntry("FictionWriter/current.txt").Open())) return r.ReadToEnd().Trim();
    }

    public static void Install(string dir, bool links, bool desktop, bool register, Action<int> progress)
    {
        dir = Path.GetFullPath(dir).TrimEnd('\\');
        string version = PayloadVersion(), list = Path.Combine(dir, "installed-files.txt"), target = Path.Combine(dir, "versions", version);
        bool update = File.Exists(list);
        if (Directory.Exists(dir) && !update && Directory.GetFileSystemEntries(dir).Length > 0) throw new InvalidOperationException("That folder already holds other files. Choose a new or empty folder.");
        if (File.Exists(Path.Combine(dir, ".fictionwriter", "vault.yaml"))) throw new InvalidOperationException("That folder is a FictionWriter library. Choose another folder for the program.");
        Directory.CreateDirectory(dir);
        if (update) Run(dir, "--stop /S", 25000);

        var known = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
        if (update) foreach (string l in File.ReadAllLines(list)) if (l.Trim() != "") known.Add(l.Trim());
        string part = target + ".unfinished";
        // The new version is unpacked beside the old one. Until the last step the old one keeps working.
        if (Directory.Exists(part)) Directory.Delete(part, true);
        var fresh = new List<KeyValuePair<string, string>>();
        using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip")) using (var z = new ZipArchive(s, ZipArchiveMode.Read))
        {
            int n = 0; string inside = "versions/" + version + "/";
            foreach (ZipArchiveEntry e in z.Entries)
            {
                n++;
                if (progress != null) progress(n * 95 / z.Entries.Count);
                string rel = e.FullName.Substring("FictionWriter/".Length);
                if (rel == "" || rel.EndsWith("/") || rel == "current.txt") continue;
                string to = rel.StartsWith(inside) ? Path.Combine(part, rel.Substring(inside.Length)) : Path.Combine(dir, rel + ".new");
                to = Path.GetFullPath(to);
                if (!to.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("The installer is damaged. Download it again.");
                Directory.CreateDirectory(Path.GetDirectoryName(to));
                e.ExtractToFile(to, true);
                if (!rel.StartsWith(inside)) fresh.Add(new KeyValuePair<string, string>(to, Path.Combine(dir, rel)));
                known.Add(rel.Replace('/', '\\'));
            }
        }
        // The new version is tried before anything is changed. Virus protection, for example, may stop it.
        Try(Path.Combine(part, "runtime", "node.exe"), Path.Combine(part, "app", "dist", "app", "main.js"), version);
        // The list is written before anything takes effect, so that everything unpacked can also be removed.
        File.WriteAllLines(list + ".new", known); Swap(list + ".new", list);
        if (Directory.Exists(target)) { string old = target + ".old"; if (Directory.Exists(old)) Directory.Delete(old, true); Directory.Move(target, old); Directory.Move(part, target); try { Directory.Delete(old, true); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
        else Directory.Move(part, target);
        foreach (var f in fresh) Swap(f.Key, f.Value);
        string cur = Path.Combine(dir, "current.txt"), was = File.Exists(cur) ? File.ReadAllText(cur).Trim() : "";
        if (was != "" && was != version) { File.WriteAllText(Path.Combine(dir, "previous.txt.new"), was); Swap(Path.Combine(dir, "previous.txt.new"), Path.Combine(dir, "previous.txt")); }
        File.WriteAllText(cur + ".new", version); Swap(cur + ".new", cur);

        string node = Path.Combine(target, "runtime", "node.exe"), icon = Path.Combine(dir, "FictionWriter.ico");
        if (links) { Link(Environment.SpecialFolder.Programs, node, icon, dir); if (desktop) Link(Environment.SpecialFolder.DesktopDirectory, node, icon, dir); }
        if (register) using (var k = Registry.CurrentUser.CreateSubKey(Key))
        {
            k.SetValue("DisplayName", "FictionWriter"); k.SetValue("DisplayVersion", version); k.SetValue("Publisher", "The FictionWriter Project"); k.SetValue("DisplayIcon", icon); k.SetValue("InstallLocation", dir);
            string remove = "\"" + Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe") + "\" -NoProfile -ExecutionPolicy RemoteSigned -File \"" + Path.Combine(dir, "uninstall.ps1") + "\"";
            k.SetValue("UninstallString", remove); k.SetValue("QuietUninstallString", remove + " -Silent");
            k.SetValue("NoModify", 1, RegistryValueKind.DWord); k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
        if (progress != null) progress(100);
    }
    static void Swap(string from, string to) { if (File.Exists(to)) File.Replace(from, to, null); else File.Move(from, to); }
    static Process Node(string node, string args, string dir) { return Process.Start(new ProcessStartInfo(node, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = dir }); }
    static void Try(string node, string program, string version)
    {
        try { using (var p = Node(node, "\"" + program + "\" --version", Path.GetDirectoryName(node))) if (!p.WaitForExit(30000) || p.ExitCode != 0) throw new InvalidOperationException("The new version does not start on this computer."); }
        catch (System.ComponentModel.Win32Exception e) { throw new InvalidOperationException(Blocked(e)); }
    }
    // 225 and 226 are Windows' numbers for a file that virus protection has stopped.
    public static string Blocked(System.ComponentModel.Win32Exception e)
    {
        return e.NativeErrorCode == 225 || e.NativeErrorCode == 226 ? "The virus protection of this computer stopped a part of FictionWriter. Leave the protection on, and please report this." : "Windows could not start a part of FictionWriter: " + e.Message + ".";
    }
    // Runs start.mjs of an installed copy with that copy's own Node.js.
    public static void Run(string dir, string args, int wait)
    {
        string cur = Path.Combine(dir, "current.txt"), start = Path.Combine(dir, "start.mjs");
        if (!File.Exists(cur) || !File.Exists(start)) return;
        string node = Path.Combine(dir, "versions", File.ReadAllText(cur).Trim(), "runtime", "node.exe");
        if (File.Exists(node)) using (var p = Node(node, "\"" + start + "\" " + args, dir)) if (wait > 0) p.WaitForExit(wait);
    }
    static void Link(Environment.SpecialFolder where, string node, string icon, string dir)
    {
        Shortcut.Save(Path.Combine(Environment.GetFolderPath(where), "FictionWriter.lnk"), node, "\"" + Path.Combine(dir, "start.mjs") + "\"", icon, dir, "Write novels with your own files and your own choice of AI");
    }
}

class Window : Form
{
    public static int Code = 1;
    readonly TextBox path = new TextBox(); readonly CheckBox desk = new CheckBox(); readonly ProgressBar bar = new ProgressBar(); readonly Button ok = new Button(), pick = new Button(), no = new Button(); readonly Label say = new Label();
    public Window(string dir)
    {
        Text = "Install FictionWriter " + Setup.PayloadVersion(); Font = new Font("Segoe UI", 10); ClientSize = new Size(560, 300); FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen; AutoScaleMode = AutoScaleMode.Dpi;
        try { Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch (ArgumentException) { }
        Add(new Label { Text = "FictionWriter is installed for you only. It needs no administrator rights. The folder for your books is chosen later, when you first open it.", Location = new Point(20, 18), Size = new Size(520, 48) });
        Add(new Label { Text = "Put the &program in", Location = new Point(20, 78), Size = new Size(300, 22) });
        path.Text = dir; path.Location = new Point(20, 102); path.Size = new Size(420, 27); path.AccessibleName = "Folder for the program"; Add(path);
        pick.Text = "&Browse..."; pick.Location = new Point(450, 101); pick.Size = new Size(90, 29); pick.Click += delegate { using (var d = new FolderBrowserDialog()) if (d.ShowDialog(this) == DialogResult.OK) path.Text = Path.Combine(d.SelectedPath, "FictionWriter"); }; Add(pick);
        desk.Text = "Also put a shortcut on the &desktop"; desk.Location = new Point(20, 142); desk.Size = new Size(400, 26); Add(desk);
        say.Location = new Point(20, 174); say.Size = new Size(520, 44); Add(say);
        bar.Location = new Point(20, 222); bar.Size = new Size(520, 14); Add(bar);
        ok.Text = "&Install"; ok.Location = new Point(340, 250); ok.Size = new Size(95, 32); ok.Click += delegate { Go(); }; Add(ok); AcceptButton = ok;
        no.Text = "Cancel"; no.Location = new Point(445, 250); no.Size = new Size(95, 32); no.Click += delegate { Close(); }; Add(no); CancelButton = no;
    }
    void Add(Control c) { Controls.Add(c); }
    void Go()
    {
        if (Code == 0)
        {
            try { Setup.Run(Path.GetFullPath(path.Text), "", 0); Close(); }
            catch (System.ComponentModel.Win32Exception e) { say.Text = "FictionWriter is installed, but it did not open. " + Setup.Blocked(e); }
            return;
        }
        ok.Enabled = pick.Enabled = path.Enabled = no.Enabled = false; say.Text = "Installing...";
        try { Setup.Install(path.Text, true, desk.Checked, true, delegate (int n) { bar.Value = n; Application.DoEvents(); }); Code = 0; say.Text = "Done. You find FictionWriter in the Start menu."; ok.Text = "&Open it"; no.Text = "Close"; }
        catch (Exception e) { say.Text = "It was not installed. " + e.Message + " A version you had before still works, or can be repaired by opening this file again."; pick.Enabled = path.Enabled = true; }
        ok.Enabled = no.Enabled = true;
    }
    protected override void OnFormClosing(FormClosingEventArgs e) { if (!no.Enabled) e.Cancel = true; base.OnFormClosing(e); }
}
