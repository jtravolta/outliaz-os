export interface MagicLinkEmailParams {
  verifyUrl: string;
  recipientEmail: string;
  workspaceName?: string;
  expiresIn?: string;
  requestedAt?: string;
  appUrl?: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatUtcTimestamp(date: Date): string {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const month = months[date.getUTCMonth()] ?? "Jan";
  const day = date.getUTCDate();
  const year = date.getUTCFullYear();
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${month} ${day}, ${year} · ${hours}:${minutes} UTC`;
}

function extractHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function renderMagicLinkEmail(
  params: MagicLinkEmailParams,
): RenderedEmail {
  const workspaceName = params.workspaceName?.trim() || "Outliaz OS";
  const expiresIn = params.expiresIn?.trim() || "15 minutes";
  const requestedAt = params.requestedAt?.trim() || formatUtcTimestamp(new Date());
  const appUrl = params.appUrl?.trim() || params.verifyUrl;
  const appHost = extractHost(appUrl);

  const safeVerifyUrl = escapeHtml(params.verifyUrl);
  const safeRecipientEmail = escapeHtml(params.recipientEmail);
  const safeWorkspaceName = escapeHtml(workspaceName);
  const safeExpiresIn = escapeHtml(expiresIn);
  const safeRequestedAt = escapeHtml(requestedAt);
  const safeAppUrl = escapeHtml(appUrl);
  const safeAppHost = escapeHtml(appHost);

  const subject = `Sign in to ${workspaceName}`;

  const text = [
    `Sign in to ${workspaceName}`,
    "",
    `Use this one-time link to sign in to ${workspaceName} (expires in ${expiresIn}):`,
    "",
    params.verifyUrl,
    "",
    `Account: ${params.recipientEmail}`,
    `Requested: ${requestedAt}`,
    "",
    "If you didn't request this sign-in link, you can safely ignore this email. No access was granted.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="X-UA-Compatible" content="IE=edge" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>${escapeHtml(subject)}</title>
    <style>
      html,
      body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        background-color: #08080a !important;
        color: #f7f7f8 !important;
        -webkit-text-size-adjust: 100%;
        -ms-text-size-adjust: 100%;
      }
      table,
      td {
        border-collapse: collapse !important;
        mso-table-lspace: 0pt !important;
        mso-table-rspace: 0pt !important;
      }
      img {
        border: 0;
        outline: none;
        text-decoration: none;
        -ms-interpolation-mode: bicubic;
      }
      a {
        text-decoration: none;
      }
      a[x-apple-data-detectors],
      .unstyle-auto-links a,
      #MessageViewBody a {
        color: inherit !important;
        text-decoration: none !important;
      }
      @media only screen and (max-width: 600px) {
        .container {
          width: 100% !important;
        }
        .card-pad {
          padding: 28px 22px !important;
        }
        .outer-pad {
          padding: 24px 12px !important;
        }
        .headline {
          font-size: 22px !important;
          line-height: 29px !important;
        }
        .cta-btn {
          width: 100% !important;
          text-align: center !important;
        }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#08080a;color:#f7f7f8;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
      Your one-time sign-in link for ${safeWorkspaceName} expires in ${safeExpiresIn}.
      &#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;
    </div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#08080a" style="width:100%;background-color:#08080a;">
      <tr>
        <td align="center" class="outer-pad" style="padding:48px 16px 40px 16px;">
          <table role="presentation" class="container" width="520" cellpadding="0" cellspacing="0" border="0" style="width:520px;max-width:520px;">
            <tr>
              <td align="left" style="padding:0 4px 20px 4px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td valign="middle" style="padding-right:8px;">
                      <span style="display:inline-block;width:8px;height:8px;border-radius:999px;background-color:#ff5028;font-size:0;line-height:0;">&nbsp;</span>
                    </td>
                    <td valign="middle" style="font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:17px;font-weight:700;letter-spacing:-0.02em;color:#f7f7f8;line-height:1;">
                      outliaz
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td bgcolor="#111115" class="card-pad" style="background-color:#111115;border:1px solid #26262e;border-radius:14px;padding:36px 34px 32px 34px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td bgcolor="#1f1412" style="background-color:#1f1412;border:1px solid #43211a;border-radius:999px;padding:5px 11px;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:500;letter-spacing:0.02em;color:#ff8466;line-height:1;">
                      SIGN-IN LINK &middot; ${safeExpiresIn}
                    </td>
                  </tr>
                </table>
                <h1 class="headline" style="margin:20px 0 10px 0;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:24px;font-weight:600;line-height:31px;letter-spacing:-0.025em;color:#f7f7f8;">
                  Sign in to your workspace
                </h1>
                <p style="margin:0 0 24px 0;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:22px;color:#a8a8b3;">
                  Use the button below to access
                  <strong style="color:#f7f7f8;font-weight:600;">${safeWorkspaceName}</strong>.
                  This link can only be used once and expires in
                  <strong style="color:#f7f7f8;font-weight:600;">${safeExpiresIn}</strong>.
                </p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="left" style="padding:0 0 24px 0;">
                      <!--[if mso]>
                      <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${safeVerifyUrl}" style="height:44px;v-text-anchor:middle;width:100%;" arcsize="22%" stroke="f" fillcolor="#f7f7f8">
                        <w:anchorlock/>
                        <center style="color:#09090b;font-family:'Segoe UI',sans-serif;font-size:14px;font-weight:600;">Continue to Outliaz &rarr;</center>
                      </v:roundrect>
                      <![endif]-->
                      <!--[if !mso]><!-->
                      <a href="${safeVerifyUrl}" target="_blank" class="cta-btn" style="display:block;width:100%;box-sizing:border-box;background-color:#f7f7f8;color:#09090b;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;line-height:44px;text-align:center;text-decoration:none;border-radius:10px;padding:0 20px;">
                        Continue to Outliaz &nbsp;&rarr;
                      </a>
                      <!--<![endif]-->
                    </td>
                  </tr>
                </table>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#0b0b0e" style="width:100%;background-color:#0b0b0e;border:1px solid #1f1f26;border-radius:10px;">
                  <tr>
                    <td style="padding:14px 16px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td style="padding:0 0 8px 0;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#8a8a97;line-height:16px;">
                            ACCOUNT
                          </td>
                          <td align="right" style="padding:0 0 8px 0;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#f7f7f8;line-height:16px;">
                            ${safeRecipientEmail}
                          </td>
                        </tr>
                        <tr>
                          <td style="padding:8px 0 0 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#8a8a97;line-height:16px;">
                            REQUESTED
                          </td>
                          <td align="right" style="padding:8px 0 0 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#a8a8b3;line-height:16px;">
                            ${safeRequestedAt}
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="padding:22px 0 18px 0;">
                      <div style="height:1px;line-height:1px;font-size:1px;background-color:#202027;">&nbsp;</div>
                    </td>
                  </tr>
                </table>
                <p style="margin:0 0 8px 0;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:12px;line-height:18px;color:#8a8a97;">
                  Button not working? Copy and paste this link into your browser:
                </p>
                <p style="margin:0;word-break:break-all;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:17px;color:#a8a8b3;">
                  <a href="${safeVerifyUrl}" target="_blank" style="color:#a8a8b3;text-decoration:underline;text-decoration-color:#3a3a45;">${safeVerifyUrl}</a>
                </p>
              </td>
            </tr>
            <tr>
              <td align="left" style="padding:20px 6px 0 6px;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:12px;line-height:19px;color:#8a8a97;">
                <p style="margin:0 0 6px 0;">
                  If you didn't request this sign-in link, you can safely ignore this email. No access was granted.
                </p>
                <p style="margin:0;color:#666673;">
                  Outliaz OS &middot; Invite-only outbound workspace &middot;
                  <a href="${safeAppUrl}" target="_blank" style="color:#8a8a97;text-decoration:none;">${safeAppHost}</a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

export interface WorkspaceInviteEmailParams {
  acceptUrl: string;
  recipientEmail: string;
  workspaceName: string;
  inviterName: string;
  role: "ADMIN" | "MEMBER" | "OWNER";
  expiresIn?: string;
  appUrl?: string;
}

export function renderWorkspaceInviteEmail(
  params: WorkspaceInviteEmailParams,
): RenderedEmail {
  const workspaceName = params.workspaceName.trim() || "Outliaz OS";
  const inviterName = params.inviterName.trim() || "A workspace admin";
  const roleLabel =
    params.role === "OWNER"
      ? "Owner"
      : params.role === "ADMIN"
        ? "Admin"
        : "Member";
  const expiresIn = params.expiresIn?.trim() || "7 days";
  const appUrl = params.appUrl?.trim() || params.acceptUrl;
  const appHost = extractHost(appUrl);

  const safeAcceptUrl = escapeHtml(params.acceptUrl);
  const safeRecipientEmail = escapeHtml(params.recipientEmail);
  const safeWorkspaceName = escapeHtml(workspaceName);
  const safeInviterName = escapeHtml(inviterName);
  const safeRoleLabel = escapeHtml(roleLabel);
  const safeExpiresIn = escapeHtml(expiresIn);
  const safeAppUrl = escapeHtml(appUrl);
  const safeAppHost = escapeHtml(appHost);

  const subject = `You're invited to join ${workspaceName} on Outliaz OS`;

  const text = [
    `You're invited to join ${workspaceName}`,
    "",
    `${inviterName} invited you to join ${workspaceName} on Outliaz OS as a ${roleLabel}.`,
    "",
    `Accept your invitation and sign in (expires in ${expiresIn}):`,
    params.acceptUrl,
    "",
    `Workspace: ${workspaceName}`,
    `Role: ${roleLabel}`,
    `Invited by: ${inviterName}`,
    `Account: ${params.recipientEmail}`,
    "",
    "If you weren't expecting this invitation, you can safely ignore this email.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta http-equiv="X-UA-Compatible" content="IE=edge" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>${escapeHtml(subject)}</title>
    <style>
      html,
      body {
        margin: 0 !important;
        padding: 0 !important;
        width: 100% !important;
        background-color: #08080a !important;
        color: #f7f7f8 !important;
        -webkit-text-size-adjust: 100%;
        -ms-text-size-adjust: 100%;
      }
      table,
      td {
        border-collapse: collapse !important;
        mso-table-lspace: 0pt !important;
        mso-table-rspace: 0pt !important;
      }
      a {
        text-decoration: none;
      }
      @media only screen and (max-width: 600px) {
        .container { width: 100% !important; }
        .card-pad { padding: 28px 22px !important; }
        .outer-pad { padding: 24px 12px !important; }
        .headline { font-size: 22px !important; line-height: 29px !important; }
        .cta-btn { width: 100% !important; text-align: center !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background-color:#08080a;color:#f7f7f8;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
      ${safeInviterName} invited you to join ${safeWorkspaceName} on Outliaz OS as ${safeRoleLabel}.
      &#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;
    </div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#08080a" style="width:100%;background-color:#08080a;">
      <tr>
        <td align="center" class="outer-pad" style="padding:48px 16px 40px 16px;">
          <table role="presentation" class="container" width="520" cellpadding="0" cellspacing="0" border="0" style="width:520px;max-width:520px;">
            <tr>
              <td align="left" style="padding:0 4px 20px 4px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td valign="middle" style="padding-right:8px;">
                      <span style="display:inline-block;width:8px;height:8px;border-radius:999px;background-color:#ff5028;font-size:0;line-height:0;">&nbsp;</span>
                    </td>
                    <td valign="middle" style="font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:17px;font-weight:700;letter-spacing:-0.02em;color:#f7f7f8;line-height:1;">
                      outliaz
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td bgcolor="#111115" class="card-pad" style="background-color:#111115;border:1px solid #26262e;border-radius:14px;padding:36px 34px 32px 34px;">
                <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td bgcolor="#1f1412" style="background-color:#1f1412;border:1px solid #43211a;border-radius:999px;padding:5px 11px;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;font-weight:500;letter-spacing:0.02em;color:#ff8466;line-height:1;">
                      TEAM INVITATION &middot; ${safeExpiresIn}
                    </td>
                  </tr>
                </table>
                <h1 class="headline" style="margin:20px 0 10px 0;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:24px;font-weight:600;line-height:31px;letter-spacing:-0.025em;color:#f7f7f8;">
                  Join ${safeWorkspaceName}
                </h1>
                <p style="margin:0 0 24px 0;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:22px;color:#a8a8b3;">
                  <strong style="color:#f7f7f8;font-weight:600;">${safeInviterName}</strong> invited you to collaborate in
                  <strong style="color:#f7f7f8;font-weight:600;">${safeWorkspaceName}</strong> as
                  <strong style="color:#f7f7f8;font-weight:600;">${safeRoleLabel}</strong>.
                  Click below to accept and sign in directly.
                </p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td align="left" style="padding:0 0 24px 0;">
                      <a href="${safeAcceptUrl}" target="_blank" class="cta-btn" style="display:block;width:100%;box-sizing:border-box;background-color:#f7f7f8;color:#09090b;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;font-weight:600;line-height:44px;text-align:center;text-decoration:none;border-radius:10px;padding:0 20px;">
                        Accept invitation &amp; sign in &nbsp;&rarr;
                      </a>
                    </td>
                  </tr>
                </table>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#0b0b0e" style="width:100%;background-color:#0b0b0e;border:1px solid #1f1f26;border-radius:10px;">
                  <tr>
                    <td style="padding:14px 16px;">
                      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td style="padding:0 0 8px 0;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#8a8a97;line-height:16px;">
                            WORKSPACE
                          </td>
                          <td align="right" style="padding:0 0 8px 0;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#f7f7f8;line-height:16px;">
                            ${safeWorkspaceName}
                          </td>
                        </tr>
                        <tr>
                          <td style="padding:8px 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#8a8a97;line-height:16px;">
                            ROLE
                          </td>
                          <td align="right" style="padding:8px 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#f7f7f8;line-height:16px;">
                            ${safeRoleLabel}
                          </td>
                        </tr>
                        <tr>
                          <td style="padding:8px 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#8a8a97;line-height:16px;">
                            INVITED BY
                          </td>
                          <td align="right" style="padding:8px 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#a8a8b3;line-height:16px;">
                            ${safeInviterName}
                          </td>
                        </tr>
                        <tr>
                          <td style="padding:8px 0 0 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#8a8a97;line-height:16px;">
                            ACCOUNT
                          </td>
                          <td align="right" style="padding:8px 0 0 0;border-top:1px solid #1c1c23;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#a8a8b3;line-height:16px;">
                            ${safeRecipientEmail}
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                </table>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                  <tr>
                    <td style="padding:22px 0 18px 0;">
                      <div style="height:1px;line-height:1px;font-size:1px;background-color:#202027;">&nbsp;</div>
                    </td>
                  </tr>
                </table>
                <p style="margin:0 0 8px 0;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:12px;line-height:18px;color:#8a8a97;">
                  Button not working? Copy and paste this link into your browser:
                </p>
                <p style="margin:0;word-break:break-all;font-family:'IBM Plex Mono',ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:17px;color:#a8a8b3;">
                  <a href="${safeAcceptUrl}" target="_blank" style="color:#a8a8b3;text-decoration:underline;text-decoration-color:#3a3a45;">${safeAcceptUrl}</a>
                </p>
              </td>
            </tr>
            <tr>
              <td align="left" style="padding:20px 6px 0 6px;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:12px;line-height:19px;color:#8a8a97;">
                <p style="margin:0 0 6px 0;">
                  If you weren't expecting this invitation, you can safely ignore this email.
                </p>
                <p style="margin:0;color:#666673;">
                  Outliaz OS &middot; Invite-only outbound workspace &middot;
                  <a href="${safeAppUrl}" target="_blank" style="color:#8a8a97;text-decoration:none;">${safeAppHost}</a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}
