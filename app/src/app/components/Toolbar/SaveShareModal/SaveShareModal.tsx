import {useMapStore} from '@/app/store/mapStore';
import {DocumentMetadata} from '@/app/utils/api/apiHandlers/types';
import {Button, Dialog, Flex, Heading, Text} from '@radix-ui/themes';
import {useEffect, useState} from 'react';
import {MapDetailsSection} from './MapDetailsSection';
import {ShareMapSection} from './ShareMapSection';
import {useSaveShareStore} from '@/app/store/saveShareStore';
import {Link1Icon} from '@radix-ui/react-icons';
import {useMapMetadata} from '@/app/hooks/useMapMetadata';
import {useEditableDocId} from '@/app/hooks/useEditableDocId';
import {DEFAULT_MAP_METADATA} from '@/app/utils/language';
import {routeForType} from '@constants/document/routes';
import {editPath} from '@/app/utils/map/editUrl';
import {useRouter} from 'next/navigation';
import {createMapDocument} from '@/app/utils/api/apiHandlers/createMapDocument';
import {ACCESS_STATES} from '@constants/document/state';
import {canSubmitDraft, getDraftSubmission} from '@/app/utils/draftSubmissions';
import {useMapSaveStatus} from '@/app/hooks/useMapSaveStatus';
import {useDraftSubmissionStore} from '@/app/store/draftSubmissionStore';

export const SaveShareModal: React.FC<{
  open: boolean;
  onClose: () => void;
  handleMetadataChange: (updates: Partial<DocumentMetadata>) => Promise<void>;
}> = ({open, onClose, handleMetadataChange}) => {
  const router = useRouter();
  const mapMetadata = useMapMetadata();
  const mapDocument = useMapStore(state => state.mapDocument);
  const setNotification = useMapStore(state => state.setNotification);
  const [innerFormState, setInnerFormState] = useState<DocumentMetadata>(
    mapMetadata ?? DEFAULT_MAP_METADATA
  );
  const [linkCopied, setLinkCopied] = useState(false);
  const setMapLock = useMapStore(state => state.setMapLock);
  const isEditing = useMapStore(state => state.mapDocument?.access === ACCESS_STATES.EDIT);
  const editableDocId = useEditableDocId();
  // An editor who temporarily switched to the read-only view: let them share their
  // own map instead of being prompted to make a copy (the copy flow is for true
  // view-only users).
  const canShareAsOwner = !isEditing && !!editableDocId;
  const generateLink = useSaveShareStore(state => state.generateLink);
  const openSubmitPrompt = useDraftSubmissionStore(state => state.openPrompt);
  const draftSubmission = getDraftSubmission(mapDocument?.document_id);
  const {isOutdated, save} = useMapSaveStatus();
  const sharingMode = useSaveShareStore(state => state.sharingMode);
  const sharePassword = useSaveShareStore(state => state.password);
  const passwordError = useSaveShareStore(state => state.passwordError);
  // Without a password, the editable share link contains the secret UUID. A plan
  // with a password never gets that link (generateLink asks for the password).
  const isSecretEditLink =
    sharingMode === ACCESS_STATES.EDIT && !sharePassword && !mapDocument?.password_required;

  const handleCopy = async () => {
    if (!mapDocument?.public_id) return;
    setMapLock({
      isLocked: true,
      reason: 'Creating map copy',
    });
    const response = await createMapDocument({
      copy_from_doc: mapDocument?.public_id,
      districtr_map_slug: mapDocument?.districtr_map_slug,
      map_type: mapDocument?.map_type,
      metadata: {
        ...mapDocument?.map_metadata,
        name: mapMetadata?.name ? `${mapMetadata.name} (Copy)` : '',
      },
    });
    if (response.ok) {
      const routePrefix = routeForType(response.response.map_type);
      router.push(
        editPath(routePrefix, response.response.document_id, response.response.public_id)
      );
      onClose();
    } else {
      setNotification({
        message: response.error.detail,
        importance: 2,
        type: 'error',
      });
    }
    setMapLock(null);
  };

  // "Done" saves everything the user changed: pending assignment edits as
  // well as the details form. A failed assignments save already surfaced
  // (conflict modal / toast) and doesn't block saving the details.
  const handleSave = async () => {
    setMapLock({isLocked: true, reason: 'Saving map'});
    if (isOutdated) await save(false, {silent: true});
    await handleMetadataChange(innerFormState);
    setMapLock(null);
    onClose();
  };

  const handleInnerFormStateChange = (updates: Partial<DocumentMetadata>) => {
    setInnerFormState(prev => ({...prev, ...updates}));
  };

  useEffect(() => handleInnerFormStateChange(mapMetadata ?? DEFAULT_MAP_METADATA), [mapMetadata]);

  useEffect(() => {
    if (linkCopied) {
      setTimeout(() => setLinkCopied(false), 2000);
    }
  }, [linkCopied]);

  return (
    <Dialog.Root open={open} onOpenChange={onClose}>
      <Dialog.Content>
        <Dialog.Title>Map Details</Dialog.Title>
        {/* Hidden description for screen readers */}
        <Dialog.Description className="invisible h-0 overflow-hidden">
          A dialog menu to update the map name, status (scratch work, in progress, or ready to
          share), advanced map details, and share link.
        </Dialog.Description>
        <Flex direction="column" gap="2">
          <MapDetailsSection
            mapMetadata={innerFormState}
            onChange={handleInnerFormStateChange}
            isEditing={isEditing}
          />
          <hr className="my-4" />
          <ShareMapSection isEditing={isEditing} />
          {isEditing && canSubmitDraft(draftSubmission, mapMetadata?.draft_status) && (
            <Button
              variant="soft"
              color="violet"
              size="3"
              className="mt-2"
              onClick={async () => {
                if (!mapDocument?.document_id) return;
                // Persist name/description edits made in this dialog first —
                // the submission prompt replaces it, and unsaved details were lost.
                await handleMetadataChange(innerFormState);
                onClose();
                openSubmitPrompt(mapDocument.document_id);
              }}
            >
              Submit to the {draftSubmission.portalId} portal
            </Button>
          )}
          {isEditing ? (
            <Flex direction="column" gap="2" className="mt-4">
              <Flex direction="row" gap="2" justify="between">
                <Button variant="soft" onClick={() => generateLink().then(setLinkCopied)} size="3">
                  <Flex direction="row" gap="2" align="center" className="flex-0 w-fit">
                    <Link1Icon />
                    <Text>{linkCopied ? 'Copied!' : 'Copy Share Link'}</Text>
                  </Flex>
                </Button>
                <Button variant="soft" onClick={handleSave} size="3" color="green">
                  Done
                </Button>
              </Flex>
              {isSecretEditLink && (
                <Text size="1" color="orange">
                  Share this link with care: anyone who has it can edit the map.
                </Text>
              )}
            </Flex>
          ) : canShareAsOwner ? (
            <Flex direction="column" gap="2" className="mt-4">
              <Text>
                You&apos;re viewing this map read-only. Switch to Draw mode to edit details or
                sharing settings.
              </Text>
              <Button
                variant="soft"
                size="3"
                onClick={() => editableDocId && generateLink(editableDocId).then(setLinkCopied)}
              >
                <Flex direction="row" gap="2" align="center" className="flex-0 w-fit">
                  <Link1Icon />
                  <Text>{linkCopied ? 'Copied!' : 'Copy Share Link'}</Text>
                </Flex>
              </Button>
              {/* The password field isn't shown here, so its error goes by the button. */}
              {passwordError && (
                <Text size="2" color="red" role="alert">
                  {passwordError}
                </Text>
              )}
              {isSecretEditLink && (
                <Text size="1" color="orange">
                  Share this link with care: anyone who has it can edit the map.
                </Text>
              )}
            </Flex>
          ) : (
            <Flex direction="column" gap="2">
              <Heading as="h3" size="5">
                View only map
              </Heading>
              <Text>
                You can view this map, but you cannot edit it. Make a copy to duplicate the plan
                under a new PlanID.
              </Text>
              <Button variant="soft" onClick={handleCopy} size="3">
                Create Copy
              </Button>
            </Flex>
          )}
        </Flex>
      </Dialog.Content>
    </Dialog.Root>
  );
};
