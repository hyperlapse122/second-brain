using Microsoft.InformationProtection.Exceptions;

namespace Mip;

public static class ErrorMapper
{
    /// <summary>
    /// Maps anything thrown while talking to the SDK onto the contract. A token the SDK asked for but the request did
    /// not carry wins over the exception the SDK then raised, because that is the real cause.
    /// </summary>
    public static MipHttpException Map(Exception ex, string? missedResource)
    {
        if (ex is MipHttpException already) return already;

        if (missedResource is not null)
            return new MipHttpException(401, ErrorCodes.NoToken,
                $"No access token for resource '{missedResource}'.", missedResource, ex);

        return ex switch
        {
            AccessDeniedException => new MipHttpException(403, ErrorCodes.AccessDenied, ex.Message, inner: ex),
            BadInputException or NotSupportedOperationException or NotSupportedException or MaxDepthReachedException =>
                new MipHttpException(422, ErrorCodes.Unsupported, ex.Message, inner: ex),
            NetworkException => new MipHttpException(502, ErrorCodes.Internal, ex.Message, inner: ex),
            _ => new MipHttpException(500, ErrorCodes.Internal, ex.Message, inner: ex),
        };
    }
}
