export const passwordOtpHtml = (otp) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f9f9f9; margin: 0; padding: 20px; }
    .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 30px; border-radius: 8px; border: 1px solid #eaeaea; }
    .header { color: #333333; font-size: 20px; font-weight: 600; margin-bottom: 15px; border-bottom: 2px solid #f0f0f0; padding-bottom: 10px; }
    .content { color: #555555; font-size: 16px; line-height: 1.5; }
    .otp { font-size: 32px; font-weight: bold; color: #2c3e50; text-align: center; margin: 20px 0; letter-spacing: 5px; }
    .footer { margin-top: 30px; font-size: 12px; color: #999999; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">Password Reset Request</div>
    <div class="content">
      <p>We received a request to reset your password. Enter the following code to proceed:</p>
      <div class="otp">${otp}</div>
      <p>This code will expire shortly. <strong>Do not share this code with anyone.</strong></p>
      <p>If you didn't request a password reset, you can safely ignore this email.</p>
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} Hilora Academy. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`
////////////////////////////////////
export const registerOtpHtml = (otp) => `
  <div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
    <h2>Welcome to Hilora Academy! 🎉</h2>
    <p>Thank you for registering. Please use the verification code below to activate your account:</p>
    <div style="background: #f4f4f4; padding: 15px; font-size: 24px; font-weight: bold; text-align: center; letter-spacing: 5px; margin: 20px 0;">
      ${otp}
    </div>
    <p>This code expires in 5 minutes.</p>
    <p>If you didn't request this, please ignore this email.</p>
  </div>
`
//////////////////////////////
export const adminRegistrationAlertHtml = ({
  adminName,
  applicantName,
  applicantEmail,
}) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f9f9f9; margin: 0; padding: 20px; }
    .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 30px; border-radius: 8px; border: 1px solid #eaeaea; }
    .header { color: #333333; font-size: 20px; font-weight: 600; margin-bottom: 15px; border-bottom: 2px solid #f0f0f0; padding-bottom: 10px; }
    .content { color: #555555; font-size: 16px; line-height: 1.6; }
    .info-box { background-color: #f4f6f8; padding: 14px 16px; border-radius: 6px; margin: 18px 0; font-size: 15px; color: #222222; }
    .footer { margin-top: 30px; font-size: 12px; color: #999999; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">New User Waiting for Approval</div>
    <div class="content">
      <p>Hello ${adminName || 'Admin'},</p>
      <p>A new user has verified their email and is currently in <strong>pending_approval</strong> status. Please update their status to <strong>active</strong> so they can access the platform:</p>
      <div class="info-box">
        <div><strong>Name:</strong> ${applicantName}</div>
        <div><strong>Email:</strong> ${applicantEmail}</div>
      </div>
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} Hilora Academy. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`
/////////////////////////export const userPendingApprovalHtml = (fullName) => `
export const userPendingApprovalHtml = (fullName) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f9f9f9; margin: 0; padding: 20px; }
    .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 30px; border-radius: 8px; border: 1px solid #eaeaea; }
    .header { color: #333333; font-size: 20px; font-weight: 600; margin-bottom: 15px; border-bottom: 2px solid #f0f0f0; padding-bottom: 10px; }
    .content { color: #555555; font-size: 16px; line-height: 1.6; }
    .footer { margin-top: 30px; font-size: 12px; color: #999999; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">Account Pending Approval</div>
    <div class="content">
      <p>Hello ${fullName},</p>
      <p>Your account at <strong>Hilora Academy</strong> has been registered and is currently in <strong>pending_approval</strong> status.</p>
      <p>You will be able to log in and access the platform once an administrator updates your status to <strong>active</strong>.</p>
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} Hilora Academy. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`
//////////////////////////////////////
export const accountStatusUpdatedHtml = ({
  fullName,
  status,
  role,
  reason,
}) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f9f9f9; margin: 0; padding: 20px; }
    .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 30px; border-radius: 8px; border: 1px solid #eaeaea; }
    .header { color: #333333; font-size: 20px; font-weight: 600; margin-bottom: 15px; border-bottom: 2px solid #f0f0f0; padding-bottom: 10px; }
    .content { color: #555555; font-size: 16px; line-height: 1.6; }
    .info-box { background-color: #f4f6f8; padding: 14px 16px; border-radius: 6px; margin: 18px 0; font-size: 15px; color: #222222; }
    .footer { margin-top: 30px; font-size: 12px; color: #999999; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">Account Status Updated</div>
    <div class="content">
      <p>Hello ${fullName || 'User'},</p>
      <p>Your account details at <strong>Hilora Academy</strong> have been updated by the administration:</p>
      <div class="info-box">
        <div><strong>Account Status:</strong> ${status}</div>
        <div><strong>Role:</strong> ${role}</div>
        ${reason ? `<div><strong>Reason:</strong> ${reason}</div>` : ''}
      </div>
      <p>If you have any questions regarding this update, please contact our support team.</p>
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} Hilora Academy. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`

export const accountApprovedHtml = (fullName) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f9f9f9; margin: 0; padding: 20px; }
    .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 30px; border-radius: 8px; border: 1px solid #eaeaea; }
    .header { color: #333333; font-size: 20px; font-weight: 600; margin-bottom: 15px; border-bottom: 2px solid #f0f0f0; padding-bottom: 10px; }
    .content { color: #555555; font-size: 16px; line-height: 1.6; }
    .status-badge { display: inline-block; background-color: #e8f8f0; color: #1e7e34; font-weight: 600; padding: 6px 12px; border-radius: 4px; margin: 10px 0; }
    .footer { margin-top: 30px; font-size: 12px; color: #999999; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">Account Approved 🎉</div>
    <div class="content">
      <p>Hello ${fullName || 'User'},</p>
      <p>Great news! Your account at <strong>Hilora Academy</strong> has been reviewed and approved by the administration.</p>
      <div class="status-badge">Status: Active</div>
      <p>You can now log in and access all features available for your account.</p>
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} Hilora Academy. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`

export const accountUnbannedHtml = ({ fullName, reason }) => `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f9f9f9; margin: 0; padding: 20px; }
    .container { max-width: 600px; margin: 0 auto; background-color: #ffffff; padding: 30px; border-radius: 8px; border: 1px solid #eaeaea; }
    .header { color: #333333; font-size: 20px; font-weight: 600; margin-bottom: 15px; border-bottom: 2px solid #f0f0f0; padding-bottom: 10px; }
    .content { color: #555555; font-size: 16px; line-height: 1.6; }
    .info-box { background-color: #f4f6f8; padding: 14px 16px; border-radius: 6px; margin: 18px 0; font-size: 15px; color: #222222; }
    .footer { margin-top: 30px; font-size: 12px; color: #999999; text-align: center; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">Account Ban Lifted</div>
    <div class="content">
      <p>Hello ${fullName || 'User'},</p>
      <p>Your account ban at <strong>Hilora Academy</strong> has been lifted by the administration, and your account is now <strong>active</strong> again.</p>
      ${reason ? `<div class="info-box"><strong>Admin Note:</strong> ${reason}</div>` : ''}
      <p>You may now log in and resume using the platform normally.</p>
    </div>
    <div class="footer">
      <p>&copy; ${new Date().getFullYear()} Hilora Academy. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`
