using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;

/**
 * A native C# helper for the M31A sandbox on Windows.
 * This helper uses Restricted Tokens and Job Objects to isolate processes.
 * It also supports internal commands for safe file I/O within the sandbox.
 */
public class M31aSandbox {
    // --- P/Invoke Constants and Structures ---
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x00000400;
    private const uint JOB_OBJECT_LIMIT_ACTIVE_PROCESS = 0x00000008;

    // AppContainer-based network isolation. When network access is denied we
    // launch the child inside a capability-less AppContainer; Windows then
    // enforces a real deny for inbound and outbound traffic (including
    // loopback) for the whole process tree, instead of relying on the Job
    // Object rate limiter that only throttles outgoing bandwidth.
    private const string APP_CONTAINER_PROFILE_NAME = "M31A.Sandbox";
    private const int HRESULT_ALREADY_EXISTS = unchecked((int)0x800700B7);
    private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private static readonly IntPtr PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = (IntPtr)0x00020009;
    
    private const int TokenIntegrityLevel = 25;
    private const uint SE_GROUP_INTEGRITY = 0x00000020;
    private const uint TOKEN_ALL_ACCESS = 0xF01FF;
    private const uint DISABLE_MAX_PRIVILEGE = 0x1;
    
    private const int SE_FILE_OBJECT = 1;
    private const uint DACL_SECURITY_INFORMATION = 0x00000004;
    private const uint LABEL_SECURITY_INFORMATION = 0x00000010;
    private const uint SDDL_REVISION_1 = 1;
    private const uint SYNCHRONIZE_ACCESS = 0x00100000;
    private const uint WAIT_OBJECT_0 = 0;
    private const int ERROR_INVALID_PARAMETER = 87;

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
        public Int64 PerProcessUserTimeLimit;
        public Int64 PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct IO_COUNTERS {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFO {
        public uint cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public uint dwX;
        public uint dwY;
        public uint dwXSize;
        public uint dwYSize;
        public uint dwXCountChars;
        public uint dwYCountChars;
        public uint dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct STARTUPINFOEX {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SECURITY_CAPABILITIES {
        public IntPtr AppContainerSid;
        public IntPtr Capabilities;
        public uint CapabilityCount;
        public uint Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_MANDATORY_LABEL {
        public SID_AND_ATTRIBUTES Label;
    }

    // --- Kernel32 P/Invokes ---
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr hThread);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int nStdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr Attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern uint GetLongPathName(string lpszShortPath, [Out] StringBuilder lpszLongPath, uint cchBuffer);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr LocalFree(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    // --- Advapi32 P/Invokes ---
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr hExistingToken, uint dwDesiredAccess, IntPtr lpTokenAttributes, uint ImpersonationLevel, uint TokenType, out IntPtr phNewToken);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool CreateRestrictedToken(IntPtr ExistingTokenHandle, uint Flags, uint DisableSidCount, IntPtr SidsToDisable, uint DeletePrivilegeCount, IntPtr PrivilegesToDelete, uint RestrictedSidCount, IntPtr SidsToRestrict, out IntPtr NewTokenHandle);

    [DllImport("advapi32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    static extern bool CreateProcessAsUser(IntPtr hToken, string lpApplicationName, string lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    // Overload used for AppContainer launches, where an extended STARTUPINFO
    // carrying PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES is required.
    [DllImport("advapi32.dll", EntryPoint = "CreateProcessAsUserW", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateProcessAsUserEx(IntPtr hToken, string lpApplicationName, string lpCommandLine, IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags, IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFOEX lpStartupInfo, out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("advapi32.dll")]
    static extern IntPtr FreeSid(IntPtr pSid);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool ImpersonateLoggedOnUser(IntPtr hToken);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool RevertToSelf();

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern bool ConvertStringSidToSid(string StringSid, out IntPtr ptrSid);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, uint TokenInformationLength);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string StringSecurityDescriptor, uint StringSDRevision, out IntPtr SecurityDescriptor, out uint SecurityDescriptorSize);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern uint SetNamedSecurityInfo(string pObjectName, int ObjectType, uint SecurityInfo, IntPtr psidOwner, IntPtr psidGroup, IntPtr pDacl, IntPtr pSacl);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetSecurityDescriptorSacl(IntPtr pSecurityDescriptor, out bool lpbSaclPresent, out IntPtr pSacl, out bool lpbSaclDefaulted);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern uint GetNamedSecurityInfo(string pObjectName, int ObjectType, uint SecurityInfo, out IntPtr ppsidOwner, out IntPtr ppsidGroup, out IntPtr ppDacl, out IntPtr ppSacl, out IntPtr ppSecurityDescriptor);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Auto)]
    static extern bool ConvertSecurityDescriptorToStringSecurityDescriptor(IntPtr pSecurityDescriptor, uint StringSDRevision, uint SecurityInfo, out string StringSecurityDescriptor, out uint StringSecurityDescriptorLen);

    // --- Userenv P/Invokes (AppContainer profile) ---
    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern int CreateAppContainerProfile(string pszAppContainerName, string pszDisplayName, string pszDescription, IntPtr pCapabilities, uint dwCapabilityCount, out IntPtr ppSidAppContainerSid);

    [DllImport("userenv.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern int DeriveAppContainerSidFromAppContainerName(string pszAppContainerName, out IntPtr ppSidAppContainerSid);

    // --- Descriptor capture/restore registry ---
    // The helper temporarily adds Low-integrity ACEs and mandatory labels to
    // real host paths. To avoid leaving persistent damage behind, the original
    // DACL (binary form) and mandatory label (SDDL form, null when absent) of
    // every modified path are captured first and restored on exit. Captures
    // are journaled to disk before any modification so a crashed helper's
    // changes can be rolled back by a later helper invocation.
    private class CapturedDescriptor {
        public string Path;
        public bool IsDirectory;
        public byte[] DaclBinary;
        public string LabelSddl; // null = no mandatory label was present
    }

    private class DescriptorRestoreRegistry {
        public Dictionary<string, CapturedDescriptor> Entries =
            new Dictionary<string, CapturedDescriptor>(StringComparer.OrdinalIgnoreCase);
    }

    // --- Main Entry Point ---
    static int Main(string[] args) {
        if (args.Length < 3) {
            Console.Error.WriteLine("Usage: M31aSandbox.exe <network:0|1> <cwd> [--forbidden-manifest <path>] [--allowed-manifest <path>] [--read-manifest <path>] <command> [args...]");
            Console.Error.WriteLine("Internal commands: __read <path>, __write <path>");
            return 1;
        }

        bool networkAccess = args[0] == "1";
        string cwd = args[1];
        HashSet<string> forbiddenPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        HashSet<string> allowedPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        HashSet<string> readPaths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int argIndex = 2;

        // 1. Parse Command Line Arguments & Manifests
        while (argIndex < args.Length) {
            if (args[argIndex] == "--forbidden-manifest") {
                if (argIndex + 1 < args.Length) {
                    if (!ParseManifest(args[argIndex + 1], forbiddenPaths)) return 1;
                    argIndex += 2;
                } else {
                    break;
                }
            } else if (args[argIndex] == "--allowed-manifest") {
                if (argIndex + 1 < args.Length) {
                    if (!ParseManifest(args[argIndex + 1], allowedPaths)) return 1;
                    argIndex += 2;
                } else {
                    break;
                }
            } else if (args[argIndex] == "--read-manifest") {
                if (argIndex + 1 < args.Length) {
                    if (!ParseManifest(args[argIndex + 1], readPaths)) return 1;
                    argIndex += 2;
                } else {
                    break;
                }
            } else {
                break;
            }
        }
        
        if (argIndex >= args.Length) {
            Console.Error.WriteLine("Error: Missing command");
            return 1;
        }

        string command = args[argIndex];

        IntPtr hToken = IntPtr.Zero;
        IntPtr hRestrictedToken = IntPtr.Zero;
        IntPtr hJob = IntPtr.Zero;
        IntPtr appContainerSidPtr = IntPtr.Zero;
        SecurityIdentifier appContainerSid = null;
        PROCESS_INFORMATION pi = new PROCESS_INFORMATION();

        DescriptorRestoreRegistry restoreRegistry = new DescriptorRestoreRegistry();
        string ownJournalPath = null;

        try {
            // Network isolation uses a capability-less AppContainer. Windows
            // enforces the deny for the whole process tree in the firewall,
            // including loopback, and no longer relies on the Job Object rate
            // limiter (which only throttled outbound bandwidth). Create the
            // stable per-user profile before capturing ACLs so the package SID
            // can be granted access to the allowed roots.
            // Internal __read/__write commands run in-process under the
            // restricted token and never launch a child, so they do not need
            // the AppContainer profile or package-SID ACEs (the latter break
            // impersonated reads of allowed files).
            if (!networkAccess && command != "__read" && command != "__write") {
                if (!TryGetAppContainerSid(out appContainerSidPtr)) {
                    Console.Error.WriteLine("Error: Failed to create or derive the AppContainer profile required for network isolation; refusing to launch.");
                    return 1;
                }
                appContainerSid = new SecurityIdentifier(appContainerSidPtr);
            }

            // Serialize stale-journal recovery, live-journal scan, capture and
            // journal write across concurrent helpers so two helpers cannot
            // capture each other's already-modified descriptors as originals.
            // The lock is released before the child runs; later helpers skip
            // paths already present in a live helper's journal.
            Mutex journalLock = null;
            bool journalLockAcquired = false;
            bool aclOk = false;
            try {
                journalLock = AcquireJournalLock(out journalLockAcquired);
                // Fail closed: if a crashed helper's descriptors cannot be
                // restored, do not launch (and do not recapture the modified
                // descriptors as if they were the originals).
                bool recovered = RecoverStaleJournals();
                HashSet<string> liveJournaledPaths = LoadLiveJournaledPaths();
                ownJournalPath = GetOwnJournalPath();

                // 2. Apply Bulk ACLs (fail-closed: abort launch on any
                // failure; the outer finally restores captured descriptors).
                aclOk = recovered && ApplyBulkAcls(allowedPaths, readPaths, forbiddenPaths, restoreRegistry, liveJournaledPaths, ownJournalPath, appContainerSid);
            } finally {
                if (journalLock != null) {
                    if (journalLockAcquired) {
                        try { journalLock.ReleaseMutex(); } catch (Exception) { }
                    }
                    journalLock.Dispose();
                }
            }

            if (!aclOk) {
                Console.Error.WriteLine("Error: Failed to establish required sandbox ACLs/labels; refusing to launch command.");
                return 1;
            }
            // 3. Duplicate Primary Token and Create Restricted Token
            if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, out hToken)) {
                Console.Error.WriteLine("Error: OpenProcessToken failed (" + Marshal.GetLastWin32Error() + ")");
                return 1;
            }

            if (!CreateRestrictedToken(hToken, DISABLE_MAX_PRIVILEGE, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out hRestrictedToken)) {
                Console.Error.WriteLine("Error: CreateRestrictedToken failed (" + Marshal.GetLastWin32Error() + ")");
                return 1;
            }

            // 4. Lower Integrity Level to "Low" (S-1-16-4096)
            IntPtr lowIntegritySid = IntPtr.Zero;
            if (!ConvertStringSidToSid("S-1-16-4096", out lowIntegritySid)) {
                Console.Error.WriteLine("Error: ConvertStringSidToSid(Low integrity) failed (" + Marshal.GetLastWin32Error() + "); refusing to launch without integrity lowering.");
                return 1;
            }
            if (lowIntegritySid != IntPtr.Zero) {
                TOKEN_MANDATORY_LABEL tml = new TOKEN_MANDATORY_LABEL();
                tml.Label.Sid = lowIntegritySid;
                tml.Label.Attributes = SE_GROUP_INTEGRITY;
                int tmlSize = Marshal.SizeOf(tml);
                IntPtr pTml = Marshal.AllocHGlobal(tmlSize);
                try {
                    Marshal.StructureToPtr(tml, pTml, false);
                    if (!SetTokenInformation(hRestrictedToken, TokenIntegrityLevel, pTml, (uint)tmlSize)) {
                        Console.Error.WriteLine("Error: SetTokenInformation failed (" + Marshal.GetLastWin32Error() + ")");
                        return 1;
                    }
                } finally {
                    Marshal.FreeHGlobal(pTml);
                }
            }

            // 5. Setup Job Object
            hJob = CreateJobObject(IntPtr.Zero, null);
            if (hJob == IntPtr.Zero) {
                Console.Error.WriteLine("Error: CreateJobObject failed (" + Marshal.GetLastWin32Error() + ")");
                return 1;
            }

            JOBOBJECT_EXTENDED_LIMIT_INFORMATION jobLimits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            jobLimits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;

            IntPtr lpJobLimits = Marshal.AllocHGlobal(Marshal.SizeOf(jobLimits));
            try {
                Marshal.StructureToPtr(jobLimits, lpJobLimits, false);
                if (!SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, lpJobLimits, (uint)Marshal.SizeOf(jobLimits))) {
                    Console.Error.WriteLine("Error: SetInformationJobObject(Limits) failed (" + Marshal.GetLastWin32Error() + ")");
                    return 1;
                }
            } finally {
                Marshal.FreeHGlobal(lpJobLimits);
            }

            // Network denial is enforced by the AppContainer token created in
            // step 7 (networkAccess == false). No Job Object rate limiter is
            // configured: throttling is not a security boundary and did not
            // block loopback traffic.

            // 6. Handle Internal Commands or External Process
            if (command == "__read") {
                if (argIndex + 1 >= args.Length) {
                    Console.Error.WriteLine("Error: Missing path for __read");
                    return 1;
                }
                string path = args[argIndex + 1];
                try {
                    CheckForbidden(path, forbiddenPaths);
                } catch (UnauthorizedAccessException e) {
                    Console.Error.WriteLine("Error: " + e.Message);
                    return 1;
                }
                return RunInImpersonation(hRestrictedToken, () => {
                    try {
                        using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                        using (Stream stdout = Console.OpenStandardOutput()) {
                            fs.CopyTo(stdout);
                        }
                        return 0;
                    } catch (Exception e) {
                        Console.Error.WriteLine("Error reading file: " + e.Message);
                        return 1;
                    }
                });
            } else if (command == "__write") {
                if (argIndex + 1 >= args.Length) {
                    Console.Error.WriteLine("Error: Missing path for __write");
                    return 1;
                }
                string path = args[argIndex + 1];
                try {
                    CheckForbidden(path, forbiddenPaths);
                } catch (UnauthorizedAccessException e) {
                    Console.Error.WriteLine("Error: " + e.Message);
                    return 1;
                }

                try {
                    using (MemoryStream ms = new MemoryStream()) {
                        using (Stream stdin = Console.OpenStandardInput()) {
                            stdin.CopyTo(ms);
                        }

                        return RunInImpersonation(hRestrictedToken, () => {
                            using (FileStream fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None)) {
                                ms.Position = 0;
                                ms.CopyTo(fs);
                            }
                            return 0;
                        });
                    }
                } catch (Exception e) {
                    Console.Error.WriteLine("Error during __write: " + e.Message);
                    return 1;
                }
            }

            // 7. Execute External Process
            string commandLine = "";
            for (int i = argIndex; i < args.Length; i++) {
                if (i > argIndex) commandLine += " ";
                commandLine += QuoteArgument(args[i]);
            }

            // CREATE_SUSPENDED keeps the child from running before it is in
            // the kill-on-close job. Do not request
            // CREATE_BREAKAWAY_FROM_JOB here: callers (CI runners, shells and
            // other sandbox managers) frequently place this helper inside a
            // job that does not allow breakaway, which makes
            // CreateProcessAsUser fail with ERROR_ACCESS_DENIED. Windows 8+
            // supports nested jobs, so assigning the suspended child to our
            // own job still succeeds and keeps the process tree contained.
            uint creationFlags = CREATE_SUSPENDED;
            bool launched = false;
            IntPtr attrList = IntPtr.Zero;
            IntPtr capsPtr = IntPtr.Zero;
            IntPtr envPtr = IntPtr.Zero;

            try {
                if (networkAccess) {
                    STARTUPINFO si = new STARTUPINFO();
                    si.cb = (uint)Marshal.SizeOf(si);
                    si.dwFlags = 0x00000100; // STARTF_USESTDHANDLES
                    si.hStdInput = GetStdHandle(-10);
                    si.hStdOutput = GetStdHandle(-11);
                    si.hStdError = GetStdHandle(-12);

                    launched = CreateProcessAsUser(hRestrictedToken, null, commandLine, IntPtr.Zero, IntPtr.Zero, true, creationFlags, IntPtr.Zero, cwd, ref si, out pi);
                } else {
                    // Capability-less AppContainer: the firewall denies both
                    // inbound and outbound traffic (including loopback) for
                    // this process and every descendant. Use the primary
                    // user token, not the restricted token created above:
                    // the AppContainer conversion of an already-restricted
                    // token applies an empty restricting-SID set and denies
                    // legitimate reads of tool directories.
                    STARTUPINFOEX si = new STARTUPINFOEX();
                    si.StartupInfo.cb = (uint)Marshal.SizeOf(si);
                    si.StartupInfo.dwFlags = 0x00000100; // STARTF_USESTDHANDLES
                    si.StartupInfo.hStdInput = GetStdHandle(-10);
                    si.StartupInfo.hStdOutput = GetStdHandle(-11);
                    si.StartupInfo.hStdError = GetStdHandle(-12);

                    IntPtr attrSize = IntPtr.Zero;
                    if (!InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize) && attrSize == IntPtr.Zero) {
                        Console.Error.WriteLine("Error: InitializeProcThreadAttributeList(size) failed (" + Marshal.GetLastWin32Error() + ")");
                        return 1;
                    }
                    attrList = Marshal.AllocHGlobal(attrSize);
                    if (!InitializeProcThreadAttributeList(attrList, 1, 0, ref attrSize)) {
                        Console.Error.WriteLine("Error: InitializeProcThreadAttributeList failed (" + Marshal.GetLastWin32Error() + ")");
                        return 1;
                    }

                    SECURITY_CAPABILITIES capabilities = new SECURITY_CAPABILITIES();
                    capabilities.AppContainerSid = appContainerSidPtr;
                    capabilities.Capabilities = IntPtr.Zero;
                    capabilities.CapabilityCount = 0;
                    capabilities.Reserved = 0;
                    capsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(capabilities));
                    Marshal.StructureToPtr(capabilities, capsPtr, false);
                    if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, capsPtr, (IntPtr)Marshal.SizeOf(capabilities), IntPtr.Zero, IntPtr.Zero)) {
                        Console.Error.WriteLine("Error: UpdateProcThreadAttribute(SECURITY_CAPABILITIES) failed (" + Marshal.GetLastWin32Error() + ")");
                        return 1;
                    }
                    si.lpAttributeList = attrList;

                    envPtr = BuildEnvironmentBlock();
                    launched = CreateProcessAsUserEx(hToken, null, commandLine, IntPtr.Zero, IntPtr.Zero, true, EXTENDED_STARTUPINFO_PRESENT | creationFlags | CREATE_UNICODE_ENVIRONMENT, envPtr, cwd, ref si, out pi);
                }
            } finally {
                if (attrList != IntPtr.Zero) {
                    DeleteProcThreadAttributeList(attrList);
                    Marshal.FreeHGlobal(attrList);
                }
                if (capsPtr != IntPtr.Zero) {
                    Marshal.FreeHGlobal(capsPtr);
                }
                if (envPtr != IntPtr.Zero) {
                    Marshal.FreeHGlobal(envPtr);
                }
            }

            if (!launched) {
                int err = Marshal.GetLastWin32Error();
                Console.Error.WriteLine("Error: CreateProcessAsUser failed (" + err + ") Command: " + commandLine);
                return 1;
            }

            if (!AssignProcessToJobObject(hJob, pi.hProcess)) {
                int err = Marshal.GetLastWin32Error();
                Console.Error.WriteLine("Error: AssignProcessToJobObject failed (" + err + ") Command: " + commandLine);
                TerminateProcess(pi.hProcess, 1);
                return 1;
            }

            ResumeThread(pi.hThread);

            if (WaitForSingleObject(pi.hProcess, 0xFFFFFFFF) == 0xFFFFFFFF) {
                int err = Marshal.GetLastWin32Error();
                Console.Error.WriteLine("Error: WaitForSingleObject failed (" + err + ")");
            }
            
            uint exitCode = 0;
            if (!GetExitCodeProcess(pi.hProcess, out exitCode)) {
                int err = Marshal.GetLastWin32Error();
                Console.Error.WriteLine("Error: GetExitCodeProcess failed (" + err + ")");
                return 1;
            }

            return (int)exitCode;
        } finally {
            // Restore every descriptor modified for this invocation. The
            // journal is deleted only after a fully successful restore; on
            // failure it is retained so a later invocation can retry.
            bool restored = RestoreAllDescriptors(restoreRegistry);
            if (restored) {
                DeleteOwnJournal(ownJournalPath);
            } else {
                Console.Error.WriteLine("Error: Failed to fully restore original ACLs/labels; journal retained for recovery on next sandbox invocation.");
            }

            if (hToken != IntPtr.Zero) CloseHandle(hToken);
            if (hRestrictedToken != IntPtr.Zero) CloseHandle(hRestrictedToken);
            if (hJob != IntPtr.Zero) CloseHandle(hJob);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (appContainerSidPtr != IntPtr.Zero) FreeSid(appContainerSidPtr);

            if (!restored) {
                // Fail closed: never report the child's exit code as success
                // when sandbox restrictions could not be fully rolled back.
                // The retained journal lets a later invocation retry.
                Console.Out.Flush();
                Console.Error.Flush();
                Environment.Exit(1);
            }
        }
    }

    // --- Helper Methods ---

    // Returns the SID of the stable per-user AppContainer used to enforce
    // network denial. The profile is created on first use (standard users may
    // do this) and reused afterwards; CreateAppContainerProfile reports
    // ERROR_ALREADY_EXISTS on later invocations, in which case the SID is
    // derived from the profile name. Any other failure is fatal for a
    // network-denied launch (fail closed).
    private static bool TryGetAppContainerSid(out IntPtr sid) {
        sid = IntPtr.Zero;
        int hr = CreateAppContainerProfile(
            APP_CONTAINER_PROFILE_NAME,
            "M31A Sandbox",
            "Network isolation profile for M31A sandboxed commands",
            IntPtr.Zero,
            0,
            out sid);
        if (hr == 0 && sid != IntPtr.Zero) {
            return true;
        }
        if (sid != IntPtr.Zero) {
            FreeSid(sid);
            sid = IntPtr.Zero;
        }
        if (hr == HRESULT_ALREADY_EXISTS) {
            int deriveHr = DeriveAppContainerSidFromAppContainerName(APP_CONTAINER_PROFILE_NAME, out sid);
            if (deriveHr == 0 && sid != IntPtr.Zero) {
                return true;
            }
            Console.Error.WriteLine("Error: DeriveAppContainerSidFromAppContainerName failed (0x" + deriveHr.ToString("X8") + ")");
            return false;
        }
        Console.Error.WriteLine("Error: CreateAppContainerProfile failed (0x" + hr.ToString("X8") + ")");
        return false;
    }

    // Fail closed: a manifest that cannot be read means the sandbox policy
    // is unknown, so the launch is aborted instead of running unrestricted.
    // Builds a sorted, double-null-terminated Unicode environment block
    // from the current process environment. AppContainer launches pass it
    // explicitly (with CREATE_UNICODE_ENVIRONMENT, without which an
    // explicit block is rejected with ERROR_INVALID_PARAMETER): inheriting
    // via lpEnvironment == NULL fails with ERROR_ENVVAR_NOT_FOUND (203)
    // from CreateProcessAsUser on GitHub-hosted Windows runners, while
    // the restricted-token path accepts NULL. (Local Windows 11 tolerates
    // NULL; runners do not.)
    //
    // The block must also contain LOCALAPPDATA: AppContainer process
    // creation expands the container's local-app-data path from the block
    // and fails with the same 203 when the entry is absent. Callers apply
    // environment sanitization before spawning this helper (strict mode
    // on GitHub-hosted runners strips everything not allowlisted), so a
    // missing LOCALAPPDATA/APPDATA is synthesized from the standard
    // per-user folders instead of failing every launch.
    private static IntPtr BuildEnvironmentBlock() {
        var vars = Environment.GetEnvironmentVariables();
        var entries = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string key in vars.Keys) {
            // Skip malformed entries: an empty name, or a name containing
            // '=' or NUL (e.g. cmd's "=C:" pseudo-variables), corrupts the
            // block and makes process creation fail with 203.
            if (string.IsNullOrEmpty(key) || key.IndexOf('=') >= 0 || key.IndexOf('\0') >= 0) {
                continue;
            }
            object value = vars[key];
            entries[key] = value == null ? string.Empty : value.ToString();
        }
        EnsurePathVariable(entries, "LOCALAPPDATA", Environment.SpecialFolder.LocalApplicationData, "AppData\\Local");
        EnsurePathVariable(entries, "APPDATA", Environment.SpecialFolder.ApplicationData, "AppData\\Roaming");
        var keys = new string[entries.Count];
        entries.Keys.CopyTo(keys, 0);
        Array.Sort(keys, StringComparer.OrdinalIgnoreCase);
        var sb = new StringBuilder();
        foreach (string key in keys) {
            sb.Append(key).Append('=').Append(entries[key]).Append('\0');
        }
        sb.Append('\0');
        byte[] bytes = Encoding.Unicode.GetBytes(sb.ToString());
        IntPtr ptr = Marshal.AllocHGlobal(bytes.Length + 2);
        Marshal.Copy(bytes, 0, ptr, bytes.Length);
        Marshal.WriteInt16(ptr, bytes.Length, 0);
        return ptr;
    }

    private static void EnsurePathVariable(Dictionary<string, string> entries, string name, Environment.SpecialFolder folder, string relativeFallback) {
        if (entries.ContainsKey(name)) {
            return;
        }
        string value = null;
        try {
            value = Environment.GetFolderPath(folder);
        } catch (Exception) {
            value = null;
        }
        if (string.IsNullOrEmpty(value)) {
            string userProfile;
            if (entries.TryGetValue("USERPROFILE", out userProfile) && !string.IsNullOrEmpty(userProfile)) {
                value = Path.Combine(userProfile, relativeFallback);
            }
        }
        if (!string.IsNullOrEmpty(value)) {
            entries[name] = value;
        }
    }

    private static bool ParseManifest(string manifestPath, HashSet<string> paths) {
        string[] lines;
        try {
            lines = File.ReadAllLines(manifestPath, Encoding.UTF8);
        } catch (Exception e) {
            Console.Error.WriteLine("Error: Failed to read sandbox manifest " + manifestPath + ": " + e.Message + "; refusing to launch.");
            return false;
        }
        foreach (string line in lines) {
            if (!string.IsNullOrWhiteSpace(line)) {
                paths.Add(GetNormalizedPath(line.Trim()));
            }
        }
        return true;
    }

    // Applies Low-integrity deny/allow ACEs, AppContainer package SID
    // ACEs (network-denied launches only) and mandatory labels to host
    // paths for the duration of one sandboxed invocation, fail-closed:
    //   1. Capture the original DACL + label of every path to modify
    //      (skipping paths a live peer helper already owns).
    //   2. Journal the captures to disk so a crashed helper's changes can be
    //      rolled back by a later invocation.
    //   3. Apply deny ACE + No-Read-Up label to forbidden paths, then allow
    //      ACE + No-Write-Up label to allowed paths.
    // Any failure returns false; the caller restores all captured
    // descriptors from the registry and refuses to launch the child.
    private static bool ApplyBulkAcls(
        HashSet<string> allowedPaths,
        HashSet<string> readPaths,
        HashSet<string> forbiddenPaths,
        DescriptorRestoreRegistry registry,
        HashSet<string> liveJournaledPaths,
        string ownJournalPath,
        SecurityIdentifier appContainerSid
    ) {
        SecurityIdentifier lowSid = new SecurityIdentifier("S-1-16-4096");

        // Mandatory-label templates: NW (No Write Up) at Low integrity for
        // allowed paths; NR (No Read Up) at Medium integrity for forbidden
        // paths so a Low-integrity child's read AND write are denied by the
        // mandatory-integrity check on the objects themselves, regardless of
        // DACL allow entries inherited from allowed parents. (Labeling a
        // parent does not relabel existing children, and an integrity-SID
        // deny ACE alone does not match during DACL access checks, so
        // phase 1 captures and phase 3 labels every existing descendant.)
        IntPtr pSdAllowDir = IntPtr.Zero;
        IntPtr pSdAllowFile = IntPtr.Zero;
        IntPtr pSdDenyDir = IntPtr.Zero;
        IntPtr pSdDenyFile = IntPtr.Zero;
        IntPtr pSaclAllowDir = IntPtr.Zero;
        IntPtr pSaclAllowFile = IntPtr.Zero;
        IntPtr pSaclDenyDir = IntPtr.Zero;
        IntPtr pSaclDenyFile = IntPtr.Zero;
        uint sdSize = 0;
        bool saclPresent = false;
        bool saclDefaulted = false;

        bool templatesOk =
            ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;OICI;NW;;;LW)", 1, out pSdAllowDir, out sdSize) &&
            ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;;NW;;;LW)", 1, out pSdAllowFile, out sdSize) &&
            ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;OICI;NR;;;ME)", 1, out pSdDenyDir, out sdSize) &&
            ConvertStringSecurityDescriptorToSecurityDescriptor("S:(ML;;NR;;;ME)", 1, out pSdDenyFile, out sdSize);
        if (templatesOk) {
            GetSecurityDescriptorSacl(pSdAllowDir, out saclPresent, out pSaclAllowDir, out saclDefaulted);
            GetSecurityDescriptorSacl(pSdAllowFile, out saclPresent, out pSaclAllowFile, out saclDefaulted);
            GetSecurityDescriptorSacl(pSdDenyDir, out saclPresent, out pSaclDenyDir, out saclDefaulted);
            GetSecurityDescriptorSacl(pSdDenyFile, out saclPresent, out pSaclDenyFile, out saclDefaulted);
            templatesOk = pSaclAllowDir != IntPtr.Zero && pSaclAllowFile != IntPtr.Zero &&
                          pSaclDenyDir != IntPtr.Zero && pSaclDenyFile != IntPtr.Zero;
        }

        try {
            if (!templatesOk) {
                Console.Error.WriteLine("Error: Failed to build mandatory label templates.");
                return false;
            }

            // Phase 1: capture originals (read-only) for every object we
            // will modify, including existing descendants of directory
            // roots. Paths owned by a live peer's journal are skipped: that
            // helper applies equivalent restrictions and will restore them.
            // Forbidden ownership wins over allowed ownership on overlap.
            HashSet<string> denyOwned = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> allowOwned = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> readOwned = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (string path in forbiddenPaths) {
                bool isDir = Directory.Exists(path);
                if (!isDir && !File.Exists(path)) continue;
                if (liveJournaledPaths.Contains(path)) {
                    denyOwned.Add(path);
                    continue;
                }
                try {
                    CaptureSubtree(path, isDir, registry, denyOwned, null);
                } catch (Exception e) {
                    Console.Error.WriteLine("Error: Failed to capture original descriptors under forbidden path " + path + ": " + e.Message);
                    return false;
                }
            }
            foreach (string path in allowedPaths) {
                if (denyOwned.Contains(path)) continue;
                bool isDir = Directory.Exists(path);
                if (!isDir && !File.Exists(path)) continue;
                if (liveJournaledPaths.Contains(path)) continue;
                try {
                    CaptureSubtree(path, isDir, registry, allowOwned, denyOwned);
                } catch (Exception e) {
                    Console.Error.WriteLine("Error: Failed to capture original descriptors under allowed path " + path + ": " + e.Message);
                    return false;
                }
            }

            // Read-only roots are granted ReadAndExecute instead of Modify.
            // Capture their existing descendants as well so AppContainer
            // children can read pre-existing files (an inheritable ACE on the
            // root only covers objects created after the ACE was applied).
            foreach (string path in readPaths) {
                if (denyOwned.Contains(path)) continue;
                bool isDir = Directory.Exists(path);
                if (!isDir && !File.Exists(path)) continue;
                if (liveJournaledPaths.Contains(path)) continue;
                try {
                    CaptureSubtree(path, isDir, registry, readOwned, denyOwned);
                } catch (Exception e) {
                    Console.Error.WriteLine("Error: Failed to capture original descriptors under read-only path " + path + ": " + e.Message);
                    return false;
                }
            }

            // Phase 2: journal captures before modifying anything.
            try {
                WriteJournal(ownJournalPath, registry);
            } catch (Exception e) {
                Console.Error.WriteLine("Error: Failed to write sandbox recovery journal: " + e.Message);
                return false;
            }

            // Phase 3a: deny ACE + Medium/NR label on every forbidden-owned
            // object (roots and existing descendants). Forbidden roots are
            // severed from DACL inheritance (protected, inherited ACEs
            // dropped) BEFORE the deny ACEs are added: allowed ancestors
            // carry inheritable Allow ACEs (Low integrity and the
            // AppContainer package SID) that the kernel propagates into
            // forbidden descendants, and an AppContainer child matches the
            // inherited package-Allow ACE and is granted access despite the
            // deny ACEs and NR label. Blocking inheritance at the forbidden
            // root keeps those inherited allows out of the subtree.
            //
            // An explicit Allow ACE for the object owner is kept in the
            // protected DACL: with deny ACEs only, the helper itself can no
            // longer set the mandatory label or restore the original DACL
            // (ACCESS_DENIED), which would strand deny-only descriptors.
            // The deny ACEs are evaluated first and match every sandboxed
            // child (Low integrity SID / package SID), so the owner ACE
            // does not weaken the barrier; the original descriptors
            // (including inheritance state) are restored on exit.
            foreach (CapturedDescriptor cap in registry.Entries.Values) {
                if (!denyOwned.Contains(cap.Path)) continue;
                string path = cap.Path;
                bool isForbiddenRoot = forbiddenPaths.Contains(path);
                try {
                    if (cap.IsDirectory) {
                        DirectorySecurity ds = new DirectoryInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                        if (isForbiddenRoot) ds.SetAccessRuleProtection(true, false);
                        ds.AddAccessRule(new FileSystemAccessRule(lowSid, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Deny));
                        if (appContainerSid != null) {
                            ds.AddAccessRule(new FileSystemAccessRule(appContainerSid, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Deny));
                        }
                        var ownerSid = ds.GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
                        if (ownerSid != null) {
                            ds.AddAccessRule(new FileSystemAccessRule(ownerSid, FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                        }
                        new DirectoryInfo(path).SetAccessControl(ds);
                    } else {
                        FileSecurity fs = new FileInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                        if (isForbiddenRoot) fs.SetAccessRuleProtection(true, false);
                        fs.AddAccessRule(new FileSystemAccessRule(lowSid, FileSystemRights.FullControl, AccessControlType.Deny));
                        if (appContainerSid != null) {
                            fs.AddAccessRule(new FileSystemAccessRule(appContainerSid, FileSystemRights.FullControl, AccessControlType.Deny));
                        }
                        var ownerSid = fs.GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
                        if (ownerSid != null) {
                            fs.AddAccessRule(new FileSystemAccessRule(ownerSid, FileSystemRights.FullControl, AccessControlType.Allow));
                        }
                        new FileInfo(path).SetAccessControl(fs);
                    }
                    uint labelResult = SetNamedSecurityInfo(path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, cap.IsDirectory ? pSaclDenyDir : pSaclDenyFile);
                    if (labelResult != 0) {
                        Console.Error.WriteLine("Error: SetNamedSecurityInfo(NR label) failed for " + path + " with error " + labelResult);
                        return false;
                    }
                } catch (Exception e) {
                    Console.Error.WriteLine("Error: Failed to apply deny ACL to " + path + ": " + e.Message);
                    return false;
                }
            }

            // Phase 3b: allow ACE + Low/NW label on every allowed-owned
            // object. Relabeling existing descendants (implicitly Medium) to
            // Low is what lets the Low-integrity child write to pre-existing
            // subdirectories and files; new objects inherit the Low label.
            foreach (CapturedDescriptor cap in registry.Entries.Values) {
                if (!allowOwned.Contains(cap.Path)) continue;
                string path = cap.Path;
                try {
                    if (cap.IsDirectory) {
                        DirectorySecurity ds = new DirectoryInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                        ds.AddAccessRule(new FileSystemAccessRule(lowSid, FileSystemRights.Modify, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                        if (appContainerSid != null) {
                            ds.AddAccessRule(new FileSystemAccessRule(appContainerSid, FileSystemRights.Modify, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                        }
                        new DirectoryInfo(path).SetAccessControl(ds);
                    } else {
                        FileSecurity fs = new FileInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                        fs.AddAccessRule(new FileSystemAccessRule(lowSid, FileSystemRights.Modify, AccessControlType.Allow));
                        if (appContainerSid != null) {
                            fs.AddAccessRule(new FileSystemAccessRule(appContainerSid, FileSystemRights.Modify, AccessControlType.Allow));
                        }
                        new FileInfo(path).SetAccessControl(fs);
                    }
                    uint labelResult = SetNamedSecurityInfo(path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, cap.IsDirectory ? pSaclAllowDir : pSaclAllowFile);
                    if (labelResult != 0) {
                        Console.Error.WriteLine("Error: SetNamedSecurityInfo(NW label) failed for " + path + " with error " + labelResult);
                        return false;
                    }
                } catch (Exception e) {
                    Console.Error.WriteLine("Error: Failed to apply allow ACL to " + path + ": " + e.Message);
                    return false;
                }
            }

            // Phase 3c: read-only ACEs + Low/NW label on every read-owned
            // object. This is what lets AppContainer children read a
            // read-only workspace, explicit read permissions and git
            // worktree metadata while keeping writes denied.
            if (appContainerSid != null) {
                foreach (CapturedDescriptor cap in registry.Entries.Values) {
                    if (!readOwned.Contains(cap.Path)) continue;
                    string path = cap.Path;
                    try {
                        if (cap.IsDirectory) {
                            DirectorySecurity ds = new DirectoryInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                            ds.AddAccessRule(new FileSystemAccessRule(lowSid, FileSystemRights.ReadAndExecute, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                            ds.AddAccessRule(new FileSystemAccessRule(appContainerSid, FileSystemRights.ReadAndExecute, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                            new DirectoryInfo(path).SetAccessControl(ds);
                        } else {
                            FileSecurity fs = new FileInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                            fs.AddAccessRule(new FileSystemAccessRule(lowSid, FileSystemRights.ReadAndExecute, AccessControlType.Allow));
                            fs.AddAccessRule(new FileSystemAccessRule(appContainerSid, FileSystemRights.ReadAndExecute, AccessControlType.Allow));
                            new FileInfo(path).SetAccessControl(fs);
                        }
                        uint labelResult = SetNamedSecurityInfo(path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, cap.IsDirectory ? pSaclAllowDir : pSaclAllowFile);
                        if (labelResult != 0) {
                            Console.Error.WriteLine("Error: SetNamedSecurityInfo(NW label) failed for " + path + " with error " + labelResult);
                            return false;
                        }
                    } catch (Exception e) {
                        Console.Error.WriteLine("Error: Failed to apply read-only ACL to " + path + ": " + e.Message);
                        return false;
                    }
                }
            }

            return true;
        } finally {
            if (pSdAllowDir != IntPtr.Zero) LocalFree(pSdAllowDir);
            if (pSdAllowFile != IntPtr.Zero) LocalFree(pSdAllowFile);
            if (pSdDenyDir != IntPtr.Zero) LocalFree(pSdDenyDir);
            if (pSdDenyFile != IntPtr.Zero) LocalFree(pSdDenyFile);
        }
    }

    // --- Descriptor capture/restore ---

    private static void CaptureOne(DescriptorRestoreRegistry registry, HashSet<string> owned, string path, bool isDir) {
        if (!registry.Entries.ContainsKey(path)) {
            registry.Entries[path] = CaptureDescriptor(path, isDir);
        }
        owned.Add(path);
    }

    private static void CaptureSubtree(string rootPath, bool rootIsDir, DescriptorRestoreRegistry registry, HashSet<string> owned, HashSet<string> pruneOwned) {
        CaptureOne(registry, owned, rootPath, rootIsDir);
        if (!rootIsDir) return;
        foreach (string entry in EnumerateDescendants(rootPath)) {
            if (pruneOwned != null && pruneOwned.Contains(entry)) continue;
            bool entryIsDir = Directory.Exists(entry);
            if (!entryIsDir && !File.Exists(entry)) continue;
            if (registry.Entries.ContainsKey(entry)) {
                owned.Add(entry);
                continue;
            }
            CaptureOne(registry, owned, entry, entryIsDir);
        }
    }

    // Lists every existing descendant of a directory root. Reparse points
    // (junctions/symlinks) are listed but not descended into: their targets
    // are resolved and listed as roots by the TS manager, and following
    // them here could relabel objects outside the sandbox roots.
    // NOTE: enumerating and relabeling whole workspace trees is O(n) in
    // tree size per invocation; this is the cost of the
    // Low-integrity/AppContainer token model (network isolation is handled
    // by the capability-less AppContainer, file isolation still needs the
    // per-object ACLs and mandatory labels below).
    private static List<string> EnumerateDescendants(string rootPath) {
        List<string> results = new List<string>();
        Stack<string> pending = new Stack<string>();
        pending.Push(rootPath);
        while (pending.Count > 0) {
            string dir = pending.Pop();
            string[] entries;
            try {
                entries = Directory.GetFileSystemEntries(dir);
            } catch (Exception e) {
                throw new InvalidOperationException("Failed to enumerate " + dir + ": " + e.Message, e);
            }
            foreach (string entry in entries) {
                results.Add(entry);
                bool isDir = Directory.Exists(entry);
                if (isDir && !IsReparsePoint(entry)) {
                    pending.Push(entry);
                }
            }
        }
        return results;
    }

    private static bool IsReparsePoint(string path) {
        try {
            return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
        } catch (Exception) {
            return false;
        }
    }

    private static CapturedDescriptor CaptureDescriptor(string path, bool isDir) {
        CapturedDescriptor cap = new CapturedDescriptor();
        cap.Path = path;
        cap.IsDirectory = isDir;
        if (isDir) {
            cap.DaclBinary = new DirectoryInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm();
        } else {
            cap.DaclBinary = new FileInfo(path).GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm();
        }
        cap.LabelSddl = CaptureLabelSddl(path);
        return cap;
    }

    private static string CaptureLabelSddl(string path) {
        IntPtr owner;
        IntPtr group;
        IntPtr dacl;
        IntPtr sacl;
        IntPtr sd;
        uint result = GetNamedSecurityInfo(path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, out owner, out group, out dacl, out sacl, out sd);
        if (result != 0) {
            throw new InvalidOperationException("GetNamedSecurityInfo(LABEL) failed for " + path + " with error " + result);
        }
        try {
            if (sacl == IntPtr.Zero) return null;
            string sddl;
            uint len;
            if (!ConvertSecurityDescriptorToStringSecurityDescriptor(sd, SDDL_REVISION_1, LABEL_SECURITY_INFORMATION, out sddl, out len)) {
                throw new InvalidOperationException("ConvertSecurityDescriptorToStringSecurityDescriptor(LABEL) failed for " + path + " with error " + Marshal.GetLastWin32Error());
            }
            return sddl;
        } finally {
            if (sd != IntPtr.Zero) LocalFree(sd);
        }
    }

    private static void RestoreDescriptor(CapturedDescriptor cap) {
        // The object may have been deleted while the sandboxed command ran.
        // There is nothing to restore in that case, and SetAccessControl on a
        // missing path throws UnauthorizedAccessException on Windows. Treat
        // missing objects as already restored so a single stale journal entry
        // cannot permanently block the sandbox.
        if (!File.Exists(cap.Path) && !Directory.Exists(cap.Path)) {
            return;
        }

        if (cap.IsDirectory) {
            DirectorySecurity ds = new DirectorySecurity();
            ds.SetSecurityDescriptorBinaryForm(cap.DaclBinary);
            new DirectoryInfo(cap.Path).SetAccessControl(ds);
        } else {
            FileSecurity fs = new FileSecurity();
            fs.SetSecurityDescriptorBinaryForm(cap.DaclBinary);
            new FileInfo(cap.Path).SetAccessControl(fs);
        }

        if (cap.LabelSddl == null) {
            uint removeResult = SetNamedSecurityInfo(cap.Path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (removeResult != 0) {
                throw new InvalidOperationException("Removing mandatory label failed for " + cap.Path + " with error " + removeResult);
            }
            return;
        }

        IntPtr pSd;
        uint sdSize;
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor(cap.LabelSddl, SDDL_REVISION_1, out pSd, out sdSize)) {
            throw new InvalidOperationException("ConvertStringSecurityDescriptorToSecurityDescriptor failed for " + cap.Path + " with error " + Marshal.GetLastWin32Error());
        }
        try {
            bool present;
            bool defaulted;
            IntPtr pSacl;
            GetSecurityDescriptorSacl(pSd, out present, out pSacl, out defaulted);
            uint result = SetNamedSecurityInfo(cap.Path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, pSacl);
            if (result != 0) {
                throw new InvalidOperationException("Restoring mandatory label failed for " + cap.Path + " with error " + result);
            }
        } finally {
            if (pSd != IntPtr.Zero) LocalFree(pSd);
        }
    }

    private static bool RestoreAllDescriptors(DescriptorRestoreRegistry registry) {
        bool allOk = true;
        foreach (CapturedDescriptor cap in registry.Entries.Values) {
            try {
                RestoreDescriptor(cap);
            } catch (Exception e) {
                allOk = false;
                Console.Error.WriteLine("Error: Failed to restore descriptor for " + cap.Path + ": " + e.Message);
            }
        }
        return allOk;
    }

    // --- Crash-recovery journal ---
    // One file per helper pid: journal-<pid>.log. Each line is tab-separated
    // Base64 fields: path, isDirectory (0/1), DACL binary, label SDDL or "-"
    // when no label was present. Written after capture, before modification;
    // deleted after successful restore. Journals whose owner pid is dead are
    // restored by the next helper invocation.

    private static string GetJournalDirectory() {
        string baseDir = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (string.IsNullOrEmpty(baseDir)) baseDir = Path.GetTempPath();
        string dir = Path.Combine(baseDir, Path.Combine("M31A", "sandbox-journals"));
        Directory.CreateDirectory(dir);
        return dir;
    }

    private static string GetOwnJournalPath() {
        return Path.Combine(GetJournalDirectory(), "journal-" + Process.GetCurrentProcess().Id + ".log");
    }

    private static string B64Encode(string value) {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value));
    }

    private static string B64Decode(string value) {
        return Encoding.UTF8.GetString(Convert.FromBase64String(value));
    }

    private static void WriteJournal(string journalPath, DescriptorRestoreRegistry registry) {
        List<string> lines = new List<string>();
        foreach (CapturedDescriptor cap in registry.Entries.Values) {
            string labelField = cap.LabelSddl == null ? "-" : B64Encode(cap.LabelSddl);
            lines.Add(B64Encode(cap.Path) + "\t" + (cap.IsDirectory ? "1" : "0") + "\t" + Convert.ToBase64String(cap.DaclBinary) + "\t" + labelField);
        }
        File.WriteAllLines(journalPath, lines.ToArray());
    }

    private static List<CapturedDescriptor> ReadJournal(string journalPath) {
        List<CapturedDescriptor> entries = new List<CapturedDescriptor>();
        foreach (string line in File.ReadAllLines(journalPath)) {
            if (string.IsNullOrWhiteSpace(line)) continue;
            try {
                string[] parts = line.Split('\t');
                if (parts.Length != 4) continue;
                CapturedDescriptor cap = new CapturedDescriptor();
                cap.Path = B64Decode(parts[0]);
                cap.IsDirectory = parts[1] == "1";
                cap.DaclBinary = Convert.FromBase64String(parts[2]);
                cap.LabelSddl = parts[3] == "-" ? null : B64Decode(parts[3]);
                entries.Add(cap);
            } catch (Exception) {
                // Skip malformed lines; a torn journal write can only lose
                // entries captured before any modification was applied.
            }
        }
        return entries;
    }

    private static bool TryParseJournalPid(string fileName, out int pid) {
        pid = 0;
        string name = Path.GetFileNameWithoutExtension(fileName);
        if (!name.StartsWith("journal-")) return false;
        return int.TryParse(name.Substring("journal-".Length), out pid);
    }

    private static bool IsProcessAlive(int pid) {
        IntPtr handle = OpenProcess(SYNCHRONIZE_ACCESS, false, pid);
        if (handle == IntPtr.Zero) {
            // ERROR_INVALID_PARAMETER means no such process; anything else
            // (e.g. access denied) means it likely exists.
            return Marshal.GetLastWin32Error() != ERROR_INVALID_PARAMETER;
        }
        try {
            return WaitForSingleObject(handle, 0) != WAIT_OBJECT_0;
        } finally {
            CloseHandle(handle);
        }
    }

    private static bool RecoverStaleJournals() {
        string dir;
        try {
            dir = GetJournalDirectory();
        } catch (Exception e) {
            Console.Error.WriteLine("Error: Failed to access sandbox journal directory: " + e.Message);
            return false;
        }
        bool overallOk = true;
        int currentPid = Process.GetCurrentProcess().Id;
        foreach (string file in Directory.GetFiles(dir, "journal-*.log")) {
            int pid;
            if (!TryParseJournalPid(file, out pid)) continue;
            if (pid == currentPid || IsProcessAlive(pid)) continue;
            try {
                List<CapturedDescriptor> entries = ReadJournal(file);
                bool allOk = true;
                foreach (CapturedDescriptor cap in entries) {
                    try {
                        RestoreDescriptor(cap);
                    } catch (Exception e) {
                        if (!File.Exists(cap.Path) && !Directory.Exists(cap.Path)) {
                            // Object is gone (e.g. a deleted temp workspace):
                            // nothing remains to restore, so it cannot leak
                            // modified descriptors into later captures.
                            Console.Error.WriteLine("Info: Journal path no longer exists, skipping restore: " + cap.Path);
                            continue;
                        }
                        allOk = false;
                        Console.Error.WriteLine("Error: Journal recovery failed for " + cap.Path + ": " + e.Message);
                    }
                }
                if (allOk) {
                    File.Delete(file);
                } else {
                    overallOk = false;
                    Console.Error.WriteLine("Error: Journal " + file + " retained after partial recovery failure.");
                }
            } catch (Exception e) {
                overallOk = false;
                Console.Error.WriteLine("Error: Failed to recover journal " + file + ": " + e.Message);
            }
        }
        return overallOk;
    }

    private static HashSet<string> LoadLiveJournaledPaths() {
        HashSet<string> paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string dir;
        try {
            dir = GetJournalDirectory();
        } catch (Exception) {
            return paths;
        }
        int currentPid = Process.GetCurrentProcess().Id;
        foreach (string file in Directory.GetFiles(dir, "journal-*.log")) {
            int pid;
            if (!TryParseJournalPid(file, out pid)) continue;
            if (pid == currentPid || !IsProcessAlive(pid)) continue;
            try {
                foreach (CapturedDescriptor cap in ReadJournal(file)) {
                    paths.Add(cap.Path);
                }
            } catch (Exception) {
                // Unreadable live journal: ignore its paths; the lock held by
                // the caller makes this a narrow race window only.
            }
        }
        return paths;
    }

    private static void DeleteOwnJournal(string journalPath) {
        if (journalPath == null) return;
        try {
            if (File.Exists(journalPath)) File.Delete(journalPath);
        } catch (Exception) {
        }
    }

    private static Mutex AcquireJournalLock(out bool acquired) {
        acquired = false;
        Mutex mutex = null;
        try {
            mutex = new Mutex(false, @"Global\M31A-Sandbox-JournalLock");
            acquired = mutex.WaitOne(TimeSpan.FromSeconds(30));
            if (!acquired) {
                mutex.Dispose();
                return null;
            }
            return mutex;
        } catch (AbandonedMutexException) {
            // Previous owner died while holding the lock; we own it now.
            acquired = true;
            return mutex;
        } catch (Exception) {
            if (mutex != null) mutex.Dispose();
            return null;
        }
    }

    private static int RunInImpersonation(IntPtr hToken, Func<int> action) {
        if (!ImpersonateLoggedOnUser(hToken)) {
            Console.Error.WriteLine("Error: ImpersonateLoggedOnUser failed (" + Marshal.GetLastWin32Error() + ")");
            return 1;
        }
        try {
            return action();
        } finally {
            RevertToSelf();
        }
    }

    private static string GetNormalizedPath(string path) {
        string fullPath = Path.GetFullPath(path);
        StringBuilder longPath = new StringBuilder(1024);
        uint result = GetLongPathName(fullPath, longPath, (uint)longPath.Capacity);
        if (result > 0 && result < longPath.Capacity) {
            return longPath.ToString();
        }
        return fullPath;
    }

    private static void CheckForbidden(string path, HashSet<string> forbiddenPaths) {
        string fullPath = GetNormalizedPath(path);
        foreach (string forbidden in forbiddenPaths) {
            if (fullPath.Equals(forbidden, StringComparison.OrdinalIgnoreCase) || fullPath.StartsWith(forbidden + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) {
                throw new UnauthorizedAccessException("Access to forbidden path is denied: " + path);
            }
        }
    }

    private static string QuoteArgument(string arg) {
        if (string.IsNullOrEmpty(arg)) return "\"\"";

        bool needsQuotes = false;
        foreach (char c in arg) {
            if (char.IsWhiteSpace(c) || c == '\"') {
                needsQuotes = true;
                break;
            }
        }

        if (!needsQuotes) return arg;

        StringBuilder sb = new StringBuilder();
        sb.Append('\"');
        for (int i = 0; i < arg.Length; i++) {
            char c = arg[i];
            if (c == '\"') {
                sb.Append("\\\"");
            } else if (c == '\\') {
                int backslashCount = 0;
                while (i < arg.Length && arg[i] == '\\') {
                    backslashCount++;
                    i++;
                }

                if (i == arg.Length) {
                    sb.Append('\\', backslashCount * 2);
                } else if (arg[i] == '\"') {
                    sb.Append('\\', backslashCount * 2 + 1);
                    sb.Append('\"');
                } else {
                    sb.Append('\\', backslashCount);
                    sb.Append(arg[i]);
                }
            } else {
                sb.Append(c);
            }
        }
        sb.Append('\"');
        return sb.ToString();
    }
}